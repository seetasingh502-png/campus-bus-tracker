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
