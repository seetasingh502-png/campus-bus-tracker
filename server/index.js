require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const app = express();
const server = http.createServer(app);

// 1. CORS & JSON Parser
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const io = new Server(server, { cors: { origin: ALLOWED_ORIGIN } });
app.use(express.json());

// 2. Security Headers (Map tiles ke liye referrerPolicy fix)
app.use(helmet({
  contentSecurityPolicy: false,
  referrerPolicy: { policy: "strict-origin-when-cross-origin" }
}));

// 3. HTTP Rate Limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: "Too many requests, please try again later."
});
app.use(limiter);

// 4. Default URL seedha Login Page par jayega
app.get('/', (req, res) => {
  res.redirect('/login.html');
});

app.use(express.static(path.join(__dirname, '../client')));

// Secret PINs
const ADMIN_PIN = process.env.ADMIN_PIN || "9988";
const DRIVER_PIN = process.env.DRIVER_PIN || "4455";

// XSS Sanitizer
function sanitize(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/[<>]/g, '').trim().slice(0, 150);
}

// ===== VERIFIED DATABASES (College ID & Driving Licence) =====
const validStudents = {
  "0827CS261001": { name: "Aditya Singh", branch: "CSE", id: "0827CS261001" },
  "0827CS261002": { name: "Rahul Verma", branch: "CSE", id: "0827CS261002" },
  "0827IT261010": { name: "Priya Sharma", branch: "IT", id: "0827IT261010" }
};

const validDrivers = {
  "MP0920180014021": { name: "Shri jeevan thakur", busNo: "G93", dl: "MP0920180014021" },
  "MP0920190018055": { name: "Suresh Patel", busNo: "G6", dl: "MP0920190018055" }
};

// ===== LOGIN API ROUTE =====
app.post('/api/login', (req, res) => {
  const { role, idNumber } = req.body || {};
  const cleanId = (idNumber || '').toUpperCase().replace(/\s+/g, '');

  if (role === 'student') {
    const studentRegex = /^[0-9]{4}[A-Z]{2}[0-9]{6}$/;
    if (!studentRegex.test(cleanId) || !validStudents[cleanId]) {
      return res.status(401).json({ success: false, message: "❌ Invalid or Unregistered College ID Card!" });
    }
    return res.json({ success: true, role: 'student', user: validStudents[cleanId], redirect: '/index.html' });
  }

  if (role === 'driver') {
    const dlRegex = /^[A-Z]{2}[0-9]{2}[0-9]{4}[0-9]{7}$/;
    if (!dlRegex.test(cleanId) || !validDrivers[cleanId]) {
      return res.status(401).json({ success: false, message: "❌ Invalid or Unverified Driving Licence Number!" });
    }
    return res.json({ success: true, role: 'driver', user: validDrivers[cleanId], redirect: '/driver.html' });
  }

  res.status(400).json({ success: false, message: "❌ Invalid login role." });
});

// ===== LOAD INDORE COLLEGE BUS ROUTES FROM routes.json =====
const routesFilePath = fs.existsSync(path.join(__dirname, 'routes.json')) ? path.join(__dirname, 'routes.json') : path.join(__dirname, '../routes.json');
let corridorsData = { corridors: [] };
try {
  corridorsData = JSON.parse(fs.readFileSync(routesFilePath, 'utf8'));
} catch (err) {
  console.error("⚠️ Could not load routes.json:", err.message);
}

const routes = {};
const busIndex = {};
const busCrowd = {};
let liveBuses = {};
let latestAlert = null;

// Har bus (G30, G93, G6, etc.) ko uske corridor ke stops ke saath map karo
corridorsData.corridors.forEach((corridor) => {
  corridor.buses.forEach((bus, i) => {
    const busName = bus.code;
    routes[busName] = {
      regNo: bus.code,
      driver: bus.driver,
      phone: bus.phone,
      corridorId: corridor.id,
      destination: corridor.name,
      stops: corridor.stops
    };
    busIndex[busName] = i % corridor.stops.length;
    busCrowd[busName] = { status: "🟢 Seats Available", updatedBy: "System" };
  });
});

function getDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// ===== NEARBY BUSES API =====
app.get('/api/nearby-buses', (req, res) => {
  const userLat = parseFloat(req.query.lat);
  const userLng = parseFloat(req.query.lng);
  const maxRadiusKm = parseFloat(req.query.radius) || 3;

  if (isNaN(userLat) || isNaN(userLng)) {
    return res.json(corridorsData.corridors);
  }

  const matchedCorridors = corridorsData.corridors.filter(corridor =>
    corridor.stops.some(stop => getDistanceKm(userLat, userLng, stop.lat, stop.lng) <= maxRadiusKm)
  );

  res.json(matchedCorridors);
});

// Har 3 second mein simulated buses move hongi
setInterval(() => {
  for (let busName in routes) {
    if (liveBuses[busName] && liveBuses[busName].isLiveDriver && (Date.now() - (liveBuses[busName].lastLiveUpdate || 0) < 60000)) continue;

    const route = routes[busName];
    const idx = busIndex[busName];
    const point = route.stops[idx];
    const crowdInfo = busCrowd[busName] || { status: "🟢 Seats Available", updatedBy: "System" };

    liveBuses[busName] = {
      name: busName,
      regNo: route.regNo,
      driver: route.driver,
      phone: route.phone,
      lat: point.lat,
      lng: point.lng,
      stop: point.name,
      stopIndex: idx,
      crowd: crowdInfo.status,
      updatedBy: crowdInfo.updatedBy,
      isLiveDriver: false
    };
    busIndex[busName] = (idx + 1) % route.stops.length;

    io.to(busName).emit('singleBusUpdate', liveBuses[busName]);
  }
  io.emit('busLocations', liveBuses);
}, 3000);

io.on('connection', (socket) => {
  let lastCrowdUpdate = 0;
  let lastRescueCheck = 0;

  socket.emit('routesData', routes);
  socket.emit('busLocations', liveBuses);
  if (latestAlert) socket.emit('adminAlert', latestAlert);

  // 0. Subscribe student ONLY to their relevant bus rooms
  socket.on('subscribeBuses', (busCodes = []) => {
    if (!Array.isArray(busCodes)) return;
    socket.rooms.forEach((room) => {
      if (room !== socket.id) socket.leave(room);
    });
    busCodes.forEach((code) => {
      const cleanCode = sanitize(code);
      if (routes[cleanCode]) socket.join(cleanCode);
    });
  });

  // 1. Live Crowd Update
  const allowedStatuses = ["🟢 Seats Available", "🟡 Standing Only", "🔴 Bus Full"];
  socket.on('updateCrowd', ({ busName, status, updatedBy } = {}) => {
    const now = Date.now();
    if (now - lastCrowdUpdate < 5000) return;
    if (!allowedStatuses.includes(status) || !routes[busName]) return;

    lastCrowdUpdate = now;
    busCrowd[busName] = { status, updatedBy: sanitize(updatedBy) || "Student" };
    if (liveBuses[busName]) {
      liveBuses[busName].crowd = status;
      liveBuses[busName].updatedBy = busCrowd[busName].updatedBy;
    }
    io.to(busName).emit('singleBusUpdate', liveBuses[busName]);
    io.emit('busLocations', liveBuses);
  });

  // 2. Real Driver GPS (PIN + DL Verified)
  socket.on('driverLocation', ({ pin, busName, lat, lng, crowd, driverName } = {}) => {
    if (pin !== DRIVER_PIN) {
      socket.emit('authError', '❌ Invalid Driver PIN!');
      return;
    }
    if (typeof lat !== 'number' || typeof lng !== 'number' || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return;
    }
    const cleanBus = sanitize(busName) || "G93";
    const status = allowedStatuses.includes(crowd) ? crowd : "🟢 Seats Available";

    busCrowd[cleanBus] = { status, updatedBy: sanitize(driverName) || "Driver" };
    liveBuses[cleanBus] = {
      name: cleanBus,
      regNo: "LIVE-GPS",
      lat,
      lng,
      stop: "Live Driver GPS 📡",
      stopIndex: -1,
      lastliveupdate: Date.now(),
      crowd: status,
      updatedBy: sanitize(driverName) || "Driver",
      isLiveDriver: true
    };
    io.to(cleanBus).emit('singleBusUpdate', liveBuses[cleanBus]);
    io.emit('busLocations', liveBuses);
    socket.emit('authSuccess', '✅ Live GPS location broadcasted!');
  });

  // 3. Admin Broadcast Alerts
  socket.on('sendAlert', ({ pin, message } = {}) => {
    if (pin !== ADMIN_PIN) {
      socket.emit('authError', '❌ Invalid Admin PIN! Access Denied.');
      return;
    }
    const cleanMsg = sanitize(message);
    if (!cleanMsg) return;
    latestAlert = cleanMsg;
    io.emit('adminAlert', cleanMsg);
    socket.emit('authSuccess', '✅ Alert broadcasted securely!');
  });

  socket.on('clearAlert', ({ pin } = {}) => {
    if (pin !== ADMIN_PIN) {
      socket.emit('authError', '❌ Invalid Admin PIN! Access Denied.');
      return;
    }
    latestAlert = null;
    io.emit('adminAlert', null);
    socket.emit('authSuccess', '✅ Alert cleared!');
  });

  // 4. Missed Bus Rescue
  socket.on('missedBus', ({ lat, lng } = {}) => {
    const now = Date.now();
    if (now - lastRescueCheck < 3000) return;
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    lastRescueCheck = now;

    const nearby = [];
    for (let busName in liveBuses) {
      const bus = liveBuses[busName];
      const distKm = getDistanceKm(lat, lng, bus.lat, bus.lng);
      const busEtaMins = Math.max(2, Math.round((distKm / 25) * 60));
      if (distKm <= 5) {
        nearby.push({
          ...bus,
          distance: distKm.toFixed(2),
          eta: busEtaMins,
          catchable: busEtaMins >= 4 && !bus.crowd.includes("Full")
        });
      }
    }
    socket.emit('rescueResult', nearby);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`🔒 Secure Server running at http://localhost:${PORT} with ${Object.keys(routes).length} buses loaded!`);
});
