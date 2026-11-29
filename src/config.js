const fs = require("fs");
const path = require("path");
const { normalizeAutomationRules } = require("./automation");

const PROFILE_COUNT = 5;
const CONFIG_FILE = "presence-config.json";
const READ_ATTEMPTS = 4;
const READ_RETRY_MS = 150;
const EXPORT_FORMAT = "rickdev-presence-profiles";
const EXPORT_FORMAT_VERSION = 2;
const MAX_IMPORT_BYTES = 1024 * 1024;
const AWAY_ACTIONS = ["off", "hide", ...Array.from({ length: PROFILE_COUNT }, (_item, index) => `profile-${index}`)];
const AWAY_MINUTES = [5, 10, 15, 30, 60];

const defaultSettings = {
  startWithWindows: false,
  autoStartPresence: false,
  autoReconnect: true,
  musicCoverLookup: true,
  musicIgnoredApps: [],
  musicVideoApps: [],
  musicDiscreetApps: [],
  awayAction: "off",
  awayMinutes: 10,
  automationRules: []
};

const defaults = {
  clientId: "",
  activityType: "playing",
  statusDisplay: "name",
  details: "Criando algo incrível",
  state: "No RickDev Presence Studio",
  rotateTexts: false,
  rotationInterval: "30",
  details2: "",
  state2: "",
  details3: "",
  state3: "",
  details4: "",
  state4: "",
  largeImageKey: "",
  largeImageText: "",
  smallImageKey: "",
  smallImageText: "",
  rotateImages: false,
  imageRotationInterval: "30",
  largeImageKey2: "",
  smallImageKey2: "",
  largeImageKey3: "",
  smallImageKey3: "",
  largeImageKey4: "",
  smallImageKey4: "",
  button1Label: "",
  button1Url: "",
  button2Label: "",
  button2Url: "",
  showTimer: true,
  timerMode: "elapsed",
  timerTime: "",
  timerStart: "",
  highPriority: false,
  musicMode: false,
  musicPlayerIcon: true,
  musicPlayerIconLarge: false,
  musicAsPlaying: false,
  musicPlayerName: false,
  musicDiscreet: false,
  musicButton: "off"
};

// Upper bounds for stored text, matching what Discord accepts for each field.
const textLimits = {
  clientId: 20,
  details: 128,
  state: 128,
  details2: 128,
  state2: 128,
  details3: 128,
  state3: 128,
  details4: 128,
  state4: 128,
  largeImageKey: 256,
  largeImageText: 128,
  smallImageKey: 256,
  smallImageText: 128,
  largeImageKey2: 256,
  smallImageKey2: 256,
  largeImageKey3: 256,
  smallImageKey3: 256,
  largeImageKey4: 256,
  smallImageKey4: 256,
  button1Label: 32,
  button1Url: 512,
  button2Label: 32,
  button2Url: 512,
  timerTime: 5,
  timerStart: 11
};

const choiceFields = {
  activityType: ["playing", "listening", "watching", "competing"],
  statusDisplay: ["name", "details", "state"],
  rotationInterval: ["15", "30", "60", "120", "300"],
  imageRotationInterval: ["15", "30", "60", "120", "300"],
  timerMode: ["elapsed", "since", "until", "manual"],
  musicButton: ["off", "auto", "youtube", "spotify", "deezer", "apple"]
};

function emptyProfile(index) {
  return {
    name: `Perfil ${index + 1}`,
    config: { ...defaults }
  };
}

// Only known fields survive, each with the type the app expects, so a
// hand-edited or imported file can never feed null or objects to the RPC code.
function normalizeConfig(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  const config = {};

  for (const [key, fallback] of Object.entries(defaults)) {
    const value = source[key];
    if (typeof fallback === "boolean") {
      config[key] = typeof value === "boolean" ? value : fallback;
    } else if (choiceFields[key]) {
      config[key] = choiceFields[key].includes(String(value)) ? String(value) : fallback;
    } else if (value === undefined) {
      config[key] = fallback;
    } else if (typeof value === "string" || typeof value === "number") {
      config[key] = String(value).slice(0, textLimits[key] || 256);
    } else {
      config[key] = "";
    }
  }

  return config;
}

function appList(raw) {
  return [...new Set((Array.isArray(raw) ? raw : [])
    .map((app) => String(app).trim().toLowerCase().slice(0, 128))
    .filter(Boolean))].slice(0, 30);
}

function normalizeSettings(raw) {
  const source = raw && typeof raw === "object" ? raw : {};
  // A test build briefly stored per-type rules as an object; its keys count
  // as blocked apps.
  const rawIgnored = Array.isArray(source.musicIgnoredApps)
    ? source.musicIgnoredApps
    : source.musicSourceRules && typeof source.musicSourceRules === "object"
      ? Object.keys(source.musicSourceRules)
      : [];

  return {
    startWithWindows: source.startWithWindows === true,
    autoStartPresence: source.autoStartPresence === true,
    autoReconnect: typeof source.autoReconnect === "boolean"
      ? source.autoReconnect
      : defaultSettings.autoReconnect,
    musicCoverLookup: typeof source.musicCoverLookup === "boolean"
      ? source.musicCoverLookup
      : defaultSettings.musicCoverLookup,
    musicIgnoredApps: appList(rawIgnored),
    musicVideoApps: appList(source.musicVideoApps),
    musicDiscreetApps: appList(source.musicDiscreetApps),
    awayAction: AWAY_ACTIONS.includes(source.awayAction) ? source.awayAction : defaultSettings.awayAction,
    awayMinutes: AWAY_MINUTES.includes(Number(source.awayMinutes))
      ? Number(source.awayMinutes)
      : defaultSettings.awayMinutes,
    automationRules: normalizeAutomationRules(source.automationRules, PROFILE_COUNT)
  };
}

function normalizeProfile(profile, index) {
  if (!profile || typeof profile !== "object") return emptyProfile(index);
  const name = typeof profile.name === "string" ? profile.name.trim().slice(0, 24) : "";
  return {
    name: name || `Perfil ${index + 1}`,
    config: normalizeConfig(profile.config)
  };
}

function clampProfileIndex(value) {
  return Math.min(Math.max(Math.trunc(Number(value)) || 0, 0), PROFILE_COUNT - 1);
}

function normalizeProfiles(data) {
  const settings = normalizeSettings(data?.settings);

  if (Array.isArray(data?.profiles)) {
    return {
      activeProfile: clampProfileIndex(data.activeProfile),
      settings,
      profiles: Array.from({ length: PROFILE_COUNT }, (_item, index) =>
        normalizeProfile(data.profiles[index], index))
    };
  }

  // Files from before profiles existed stored a single config at the root.
  return {
    activeProfile: 0,
    settings,
    profiles: [
      { name: "Perfil 1", config: normalizeConfig(data) },
      ...Array.from({ length: PROFILE_COUNT - 1 }, (_item, index) => emptyProfile(index + 1))
    ]
  };
}

// Write to a sibling file first and swap it in, so a crash or power loss in
// the middle of a save can never leave a truncated file behind.
function writeJsonAtomic(target, data, fileSystem = fs) {
  const temporary = `${target}.tmp-${process.pid}`;
  fileSystem.writeFileSync(temporary, JSON.stringify(data, null, 2), "utf8");

  try {
    fileSystem.renameSync(temporary, target);
  } catch (error) {
    if (!["EPERM", "EACCES", "EBUSY"].includes(error.code)) {
      try { fileSystem.rmSync(temporary, { force: true }); } catch { /* best effort */ }
      throw error;
    }
    // Antivirus or indexers can briefly lock the target on Windows; a plain
    // copy still beats losing the save.
    fileSystem.copyFileSync(temporary, target);
    try { fileSystem.rmSync(temporary, { force: true }); } catch { /* best effort */ }
  }
}

function timestampForFile(date = new Date()) {
  return date.toISOString().replace(/[:.]/g, "-");
}

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function createConfigStore(getDirectory, options = {}) {
  const fileSystem = options.fileSystem || fs;
  const onCorrupted = options.onCorrupted || (() => {});
  const onUnreadable = options.onUnreadable || (() => {});
  const wait = options.wait || pause;
  let writesBlocked = false;

  function configPath() {
    return path.join(getDirectory(), CONFIG_FILE);
  }

  function readConfig() {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return fileSystem.readFileSync(configPath(), "utf8");
      } catch (error) {
        if (error.code === "ENOENT") return undefined;
        if (attempt >= READ_ATTEMPTS) throw error;
        wait(READ_RETRY_MS);
      }
    }
  }

  function load() {
    let raw;
    try {
      raw = readConfig();
    } catch {
      writesBlocked = true;
      onUnreadable();
      return normalizeProfiles();
    }
    if (raw === undefined) return normalizeProfiles();

    try {
      return normalizeProfiles(JSON.parse(raw.replace(/^﻿/, "")));
    } catch {
      // Keep the unreadable file for manual recovery instead of silently
      // overwriting it on the next save.
      const backup = path.join(getDirectory(), `presence-config.corrompido-${timestampForFile()}.json`);
      try {
        fileSystem.renameSync(configPath(), backup);
        onCorrupted(backup);
      } catch {
        // If the file cannot be moved, the defaults are still used for now.
      }
      return normalizeProfiles();
    }
  }

  function save(data) {
    const normalized = normalizeProfiles(data);
    if (writesBlocked) return normalized;
    fileSystem.mkdirSync(getDirectory(), { recursive: true });
    writeJsonAtomic(configPath(), normalized, fileSystem);
    return normalized;
  }

  return { configPath, load, save };
}

function buildProfileExport(profile, appVersion, now = new Date()) {
  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    appVersion: String(appVersion || ""),
    exportedAt: now.toISOString(),
    profiles: [normalizeProfile(profile, 0)]
  };
}

function isDefaultProfileName(name) {
  const match = /^Perfil (\d+)$/.exec(String(name || "").trim());
  return !String(name || "").trim() || Boolean(match && Number(match[1]) >= 1 && Number(match[1]) <= PROFILE_COUNT);
}

function replaceProfile(store, index, profile) {
  const normalized = normalizeProfiles(store);
  const incoming = isDefaultProfileName(profile?.name) ? { ...profile, name: "" } : profile;
  return {
    ...normalized,
    profiles: normalized.profiles.map((current, position) => (position === index ? normalizeProfile(incoming, index) : current))
  };
}

function profileChoiceLabels(profiles) {
  return profiles.map((profile, index) => `${index + 1}. ${String(profile.name).replace(/&/g, "&&")}`);
}

function profileFileName(name) {
  const slug = String(name || "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 40)
    .replace(/^-+|-+$/g, "");
  return `rickdev-presence-${slug || "perfil"}.json`;
}

// Accepts files exported by the Studio and the app's own presence-config.json.
function parseProfilesImport(text) {
  if (Buffer.byteLength(String(text || ""), "utf8") > MAX_IMPORT_BYTES) {
    throw new Error("O arquivo é grande demais para ser um arquivo de perfis.");
  }

  let data;
  try {
    data = JSON.parse(String(text || "").replace(/^﻿/, ""));
  } catch {
    throw new Error("O arquivo selecionado não é um JSON válido.");
  }

  if (data && typeof data === "object" && data.format !== undefined && data.format !== EXPORT_FORMAT) {
    throw new Error("O arquivo não foi exportado pelo RickDev Presence Studio.");
  }
  if (Number(data?.formatVersion) > EXPORT_FORMAT_VERSION) {
    throw new Error("Este arquivo foi exportado por uma versão mais nova do Studio. Atualize o aplicativo para importá-lo.");
  }

  const profiles = (Array.isArray(data?.profiles) ? data.profiles.slice(0, PROFILE_COUNT) : [])
    .filter((profile) => profile && typeof profile === "object");
  if (!profiles.length) {
    throw new Error("Nenhum perfil foi encontrado no arquivo.");
  }

  return { profiles: profiles.map(normalizeProfile) };
}

module.exports = {
  EXPORT_FORMAT,
  MAX_IMPORT_BYTES,
  PROFILE_COUNT,
  buildProfileExport,
  createConfigStore,
  defaultSettings,
  defaults,
  normalizeConfig,
  normalizeProfiles,
  normalizeSettings,
  parseProfilesImport,
  profileChoiceLabels,
  profileFileName,
  replaceProfile,
  writeJsonAtomic
};
