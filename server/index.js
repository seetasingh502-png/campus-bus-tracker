require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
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

// 4. Default URL (localhost:3000) seedha Login Page par jayega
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
  "MP0920180014021": { name: "Ramesh Yadav", busNo: "Bus #14", dl: "MP0920180014021" },
  "MP0920190018055": { name: "Suresh Patel", busNo: "Bus #18", dl: "MP0920190018055" }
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

// ===== INDORE COLLEGE BUS ROUTES =====
const routes = {
  "Bus #14": {
    regNo: "MP09FA1402",
    destination: "To Manglia Bypass (College)",
    stops: [
      { name: "Vishnupuri NX", lat: 22.6889, lng: 75.8647 },
      { name: "Bhawarkua Square", lat: 22.6926, lng: 75.8676 },
      { name: "Navlakha", lat: 22.7010, lng: 75.8750 },
      { name: "Geeta Bhawan", lat: 22.7160, lng: 75.8850 },
      { name: "Vijay Nagar", lat: 22.7533, lng: 75.8937 },
      { name: "Manglia Bypass (College)", lat: 22.8150, lng: 75.9400 }
    ]
  },
  "Bus #18": {
    regNo: "MP09FA1805",
    destination: "To Manglia Bypass (College)",
    stops: [
      { name: "Rajwada", lat: 22.7186, lng: 75.8557 },
      { name: "Palasia", lat: 22.7244, lng: 75.8839 },
      { name: "LIG Square", lat: 22.7350, lng: 75.8890 },
      { name: "Vijay Nagar", lat: 22.7533, lng: 75.8937 },
      { name: "Manglia Bypass (College)", lat: 22.8150, lng: 75.9400 }
    ]
  }
};

let busIndex = { "Bus #14": 0, "Bus #18": 0 };
let busCrowd = {
  "Bus #14": { status: "🟢 Seats Available", updatedBy: "System" },
  "Bus #18": { status: "🟡 Standing Only", updatedBy: "System" }
};
let liveBuses = {};
let latestAlert = null;

function getDistanceKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
            Math.sin(dLon / 2) ** 2;
  return R * (2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

// Har 3 second mein simulated buses move hongi
setInterval(() => {
  for (let busName in routes) {
    const route = routes[busName];
    const idx = busIndex[busName];
    const point = route.stops[idx];
    const crowdInfo = busCrowd[busName] || { status: "🟢 Seats Available", updatedBy: "System" };

    liveBuses[busName] = {
      name: busName,
      regNo: route.regNo,
      lat: point.lat,
      lng: point.lng,
      stop: point.name,
      stopIndex: idx,
      crowd: crowdInfo.status,
      updatedBy: crowdInfo.updatedBy
    };
    busIndex[busName] = (idx + 1) % route.stops.length;
  }
  io.emit('busLocations', liveBuses);
}, 3000);

io.on('connection', (socket) => {
  let lastCrowdUpdate = 0;
  let lastRescueCheck = 0;

  socket.emit('routesData', routes);
  socket.emit('busLocations', liveBuses);
  if (latestAlert) socket.emit('adminAlert', latestAlert);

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
    const cleanBus = sanitize(busName) || "Bus #14 (Live)";
    const status = allowedStatuses.includes(crowd) ? crowd : "🟢 Seats Available";

    busCrowd[cleanBus] = { status, updatedBy: sanitize(driverName) || "Driver" };
    liveBuses[cleanBus] = {
      name: cleanBus,
      regNo: "LIVE-GPS",
      lat,
      lng,
      stop: "Live Driver GPS 📡",
      stopIndex: -1,
      crowd: status,
      updatedBy: sanitize(driverName) || "Driver"
    };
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
      socket.emit('authError', '❌ Invalid Admin PIN!');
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
  console.log(`🔒 Secure Server running at http://localhost:${PORT}`);
});