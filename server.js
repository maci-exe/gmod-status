require("dotenv").config();
const session = require("express-session");
const bcrypt = require("bcrypt");

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;
const SESSION_SECRET = process.env.SESSION_SECRET;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASSWORD_HASH = process.env.ADMIN_PASSWORD_HASH;

const express = require("express");
const path = require("path");
const fs = require("fs");
const { GameDig } = require("gamedig");


const app = express();

/*
  =========================
  CONFIG
  =========================
*/

const SERVER_CONFIG = {
  type: "garrysmod",
  host: "84.200.229.42",
  port: 27015
};

const WEB_PORT = 3000;


const WATCH_FILE = path.join(__dirname, "players.json");
const PLAYTIME_FILE = path.join(__dirname, "playtime.json");

const CACHE_TIME_MS = 15000;

const TRACKED_PLAYER_NAME = "maci";
const MIN_SESSION_MINUTES = 30;
const WEEKLY_TARGET_MINUTES = 120;

/*
  =========================
  STATE
  =========================
*/

let cache = {
  timestamp: 0,
  data: null
};

let lastOnlinePlayers = new Set();

let maciSessionStart = null;

/*
  =========================
  MIDDLEWARE
  =========================
*/

app.use(express.json());

app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: false,
    maxAge: 1000 * 60 * 60 * 12
  }
}));

app.use(express.static(path.join(__dirname, "public")));

/*
  =========================
  FILE HELPERS
  =========================
*/

function ensureJsonFile(filePath, defaultValue) {
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, JSON.stringify(defaultValue, null, 2));
  }
}

function loadMarkedPlayers() {
  ensureJsonFile(WATCH_FILE, []);
  return JSON.parse(fs.readFileSync(WATCH_FILE, "utf8"));
}

function saveMarkedPlayers(players) {
  fs.writeFileSync(WATCH_FILE, JSON.stringify(players, null, 2));
}

function loadPlaytimeData() {
  ensureJsonFile(PLAYTIME_FILE, {});
  return JSON.parse(fs.readFileSync(PLAYTIME_FILE, "utf8"));
}

function savePlaytimeData(data) {
  fs.writeFileSync(PLAYTIME_FILE, JSON.stringify(data, null, 2));
}

/*
  =========================
  DISCORD
  =========================
*/

async function sendDiscordMessage(message) {
  if (
    !DISCORD_WEBHOOK_URL ||
    DISCORD_WEBHOOK_URL.includes("HIER_DEINE")
  ) {
    console.warn("Discord Webhook URL fehlt.");
    return;
  }

  try {
    await fetch(DISCORD_WEBHOOK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        content: message
      })
    });
  } catch (error) {
    console.error("Discord Webhook Fehler:", error.message);
  }
}

/*
  =========================
  WEEK / PLAYTIME TRACKING
  =========================
*/

function getWeekKey() {
  const now = new Date();

  const date = new Date(
    Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  );

  const dayNumber = date.getUTCDay() || 7;

  date.setUTCDate(date.getUTCDate() + 4 - dayNumber);

  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));

  const weekNumber = Math.ceil((((date - yearStart) / 86400000) + 1) / 7);

  return `${date.getUTCFullYear()}-KW${weekNumber}`;
}

async function trackMaciPlaytime(players) {
  const weekKey = getWeekKey();

  const playtimeData = loadPlaytimeData();

  if (!playtimeData[weekKey]) {
    playtimeData[weekKey] = {
      minutes: 0,
      alertSent: false
    };
  }

  const maciOnline = players.some(
    player =>
      player.name &&
      player.name.toLowerCase() === TRACKED_PLAYER_NAME.toLowerCase()
  );

  const now = Date.now();

  if (maciOnline && !maciSessionStart) {
    maciSessionStart = now;
    return;
  }

  if (!maciOnline && maciSessionStart) {
    const sessionMinutes = Math.floor((now - maciSessionStart) / 60000);

    if (sessionMinutes >= MIN_SESSION_MINUTES) {
      playtimeData[weekKey].minutes += sessionMinutes;
    }

    maciSessionStart = null;

    savePlaytimeData(playtimeData);
    return;
  }

  if (maciOnline && maciSessionStart) {
    const currentSessionMinutes = Math.floor(
      (now - maciSessionStart) / 60000
    );

    const effectiveSessionMinutes =
      currentSessionMinutes >= MIN_SESSION_MINUTES
        ? currentSessionMinutes
        : 0;

    const totalThisWeek =
      playtimeData[weekKey].minutes + effectiveSessionMinutes;

    if (
      totalThisWeek >= WEEKLY_TARGET_MINUTES &&
      !playtimeData[weekKey].alertSent
    ) {
      await sendDiscordMessage(
        `@here "${TRACKED_PLAYER_NAME}" hat diese Woche ${totalThisWeek} Minuten gespielt und damit 2h erreicht.`
      );

      playtimeData[weekKey].alertSent = true;

      savePlaytimeData(playtimeData);
    }
  }
}

/*
  =========================
  WATCHLIST JOIN ALERTS
  =========================
*/

async function checkWatchlistJoins(players) {
  const markedPlayers = loadMarkedPlayers();

  const currentOnlinePlayers = new Set(
    players
      .filter(player => player.name)
      .map(player => player.name.toLowerCase())
  );

  for (const player of players) {
    if (!player.name) continue;

    const playerName = player.name.toLowerCase();

    const marked = markedPlayers.find(
      p => p.name.toLowerCase() === playerName
    );

    const wasOfflineBefore = !lastOnlinePlayers.has(playerName);

    if (
      marked &&
      marked.category === "Watchlist" &&
      wasOfflineBefore
    ) {
      await sendDiscordMessage(`@here "${player.name}" ist gejoint`);
    }
  }

  lastOnlinePlayers = currentOnlinePlayers;
}

/*

function requireLogin(req, res, next) {
  if (req.session && req.session.loggedIn) {
    return next();
  }

  return res.status(401).json({
    error: "Nicht eingeloggt"
  });
}

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body;

  if (username !== ADMIN_USER) {
    return res.status(401).json({
      success: false,
      error: "Login fehlgeschlagen"
    });
  }

  const passwordOk = await bcrypt.compare(password, ADMIN_PASSWORD_HASH);

  if (!passwordOk) {
    return res.status(401).json({
      success: false,
      error: "Login fehlgeschlagen"
    });
  }

  req.session.loggedIn = true;

  res.json({
    success: true
  });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({
      success: true
    });
  });
});

app.get("/api/auth-status", (req, res) => {
  res.json({
    loggedIn: !!req.session.loggedIn
  });
});

  =========================
  API ROUTES
  =========================
*/
function requireLogin(req, res, next) {
  if (req.session && req.session.loggedIn) {
    return next();
  }

  return res.status(401).json({
    error: "Nicht eingeloggt"
  });
}

app.post("/api/login", async (req, res) => {
  const { username, password } = req.body;

  if (username !== ADMIN_USER) {
    return res.status(401).json({
      success: false,
      error: "Login fehlgeschlagen"
    });
  }

  const passwordOk = await bcrypt.compare(password, ADMIN_PASSWORD_HASH);

  if (!passwordOk) {
    return res.status(401).json({
      success: false,
      error: "Login fehlgeschlagen"
    });
  }

  req.session.loggedIn = true;

  res.json({
    success: true
  });
});

app.post("/api/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({
      success: true
    });
  });
});

app.get("/api/auth-status", (req, res) => {
  res.json({
    loggedIn: !!req.session.loggedIn
  });
});

app.get("/api/server-status", async (req, res) => {
  try {
    const now = Date.now();

    if (cache.data && now - cache.timestamp < CACHE_TIME_MS) {
      return res.json(cache.data);
    }

    const state = await GameDig.query(SERVER_CONFIG);

    await checkWatchlistJoins(state.players);
    await trackMaciPlaytime(state.players);

    const data = {
      online: true,
      name: state.name,
      map: state.map,
      playersOnline: state.players.length,
      maxPlayers: state.maxplayers,
      ping: state.ping,
      players: state.players.map(player => ({
        name: player.name || "Unbekannt",
        score: player.raw?.score ?? 0,
        playtime: Math.floor((player.raw?.time ?? 0) / 60)
      }))
    };

    cache = {
      timestamp: now,
      data
    };

    res.json(data);

  } catch (error) {
    console.error(error);

    res.status(500).json({
      online: false,
      error: "Server nicht erreichbar"
    });
  }
});

app.get("/api/marked-players", (req, res) => {
  res.json(loadMarkedPlayers());
});

app.post("/api/marked-players", requireLogin, (req, res) => {
  const { name, category } = req.body;

  const allowedCategories = ["Einheit", "Watchlist", "Buddys"];

  if (!name || !category || !allowedCategories.includes(category)) {
    return res.status(400).json({
      error: "Name oder Kategorie ungültig"
    });
  }

  const players = loadMarkedPlayers();

  const exists = players.some(
    p => p.name.toLowerCase() === name.toLowerCase()
  );

  if (exists) {
    return res.status(409).json({
      error: "Spieler existiert bereits"
    });
  }

  players.push({
    name: name.trim(),
    category
  });

  saveMarkedPlayers(players);

  res.json({
    success: true
  });
});

app.delete("/api/marked-players/:name", requireLogin, (req, res) => {
  const name = req.params.name.toLowerCase();

  const players = loadMarkedPlayers();

  const filtered = players.filter(
    p => p.name.toLowerCase() !== name
  );

  saveMarkedPlayers(filtered);

  res.json({
    success: true
  });
});

/*
  =========================
  START SERVER
  =========================
*/

app.listen(WEB_PORT, () => {
  console.log(`Website läuft auf http://localhost:${WEB_PORT}`);
});