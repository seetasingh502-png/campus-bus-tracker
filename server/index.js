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
  "MP0920180014021": { name: "Ramesh Yadav", busNo: "G93", dl: "MP0920180014021" },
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
const routesFilePath = path.join(__dirname, 'routes.json');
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
  const R =
