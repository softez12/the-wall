// Vercel Serverless entry: весь Express-бэкенд живёт в ../server.js
// server.js сам определяет Vercel (process.env.VERCEL) и не слушает порт,
// а экспортирует app — Vercel вызывает его как функцию.
module.exports = require('../server.js');
