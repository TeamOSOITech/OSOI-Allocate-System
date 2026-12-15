// src/modules/attendance/iclock.routes.js
//
// The endpoint an eSSL / ZKTeco machine talks to ("ADMS" / Cloud Server push).
// The machine is not a browser: no cookies, no CSRF token, no login. So this
// router is mounted in server.js BEFORE the CSRF + JSON body middleware, and
// protects itself instead:
//   - only machines whose serial number is registered in attendance_devices
//     are accepted (everything else gets 403 and nothing is stored)
//   - rate-limited per serial number
//   - bodies are plain text and size-capped
//
// Protocol (all plain text):
//   GET  /iclock/cdata?SN=..            handshake -> we reply with settings
//   POST /iclock/cdata?SN=..&table=ATTLOG   punches, one per line -> "OK"
//   GET  /iclock/getrequest?SN=..       "any commands for me?" -> "OK"
//   POST /iclock/devicecmd?SN=..        command results -> "OK"

const router = require("express").Router();
const rateLimit = require("express-rate-limit");
const punches = require("./punches.service");

const snOf = (req) =>
  String(req.query.SN || req.query.sn || "")
    .trim()
    .slice(0, 64);

router.use(
  rateLimit({
    windowMs: 60 * 1000,
    max: Number(process.env.ICLOCK_RATE_LIMIT_MAX) || 240,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: (req) => "sn:" + (snOf(req) || "none"),
    handler: (req, res) => res.status(429).type("text/plain").send("BUSY"),
  }),
);

const send = (res, body, code = 200) =>
  res.status(code).type("text/plain").send(body);

// Look the machine up; replies 403 itself if it is not registered.
async function requireDevice(req, res) {
  const sn = snOf(req);
  if (!sn) {
    send(res, "UNKNOWN DEVICE", 403);
    return null;
  }
  const device = await punches.getDevice(sn);
  if (!device) {
    // Visible in the server log so you can copy the SN and register it.
    console.warn(`ICLOCK: unregistered machine tried to connect, SN=${sn}`);
    send(res, "UNKNOWN DEVICE", 403);
    return null;
  }
  return device;
}

const handler = (fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (err) {
    console.error("ICLOCK error:", err?.message || err);
    send(res, "ERROR", 500); // machine will retry later
  }
};

// Handshake
router.get(
  "/cdata",
  handler(async (req, res) => {
    const device = await requireDevice(req, res);
    if (!device) return;
    await punches.touchDevice(device);

    send(
      res,
      [
        `GET OPTION FROM: ${device.serial_number}`,
        `ATTLOGStamp=${device.last_attlog_stamp || "None"}`,
        "OPERLOGStamp=9999",
        "ErrorDelay=60",
        "Delay=30",
        "TransTimes=00:00;14:00",
        "TransInterval=1",
        "TransFlag=TransData AttLog",
        "Realtime=1", // push each punch immediately
        "Encrypt=0",
        "",
      ].join("\n"),
    );
  }),
);

// Data upload
router.post(
  "/cdata",
  handler(async (req, res) => {
    const device = await requireDevice(req, res);
    if (!device) return;

    const table = String(req.query.table || "").toUpperCase();
    if (table !== "ATTLOG") {
      await punches.touchDevice(device);
      return send(res, "OK"); // users / oplog / photos: not needed
    }

    const parsed = punches.parseAttLog(req.body);
    const result = parsed.length
      ? await punches.ingestPunches(device, parsed)
      : { stored: 0, unmatched: 0 };

    await punches.touchDevice(device, {
      punched: parsed.length > 0,
      stamp: req.query.Stamp || null,
    });

    if (result.unmatched > 0) {
      console.warn(
        `ICLOCK: ${result.unmatched} punch(es) from SN=${device.serial_number} ` +
          `have a user id that matches no Employee ID`,
      );
    }
    send(res, "OK");
  }),
);

router.get(
  "/getrequest",
  handler(async (req, res) => {
    const device = await requireDevice(req, res);
    if (!device) return;
    send(res, "OK");
  }),
);

router.post(
  "/devicecmd",
  handler(async (req, res) => {
    const device = await requireDevice(req, res);
    if (!device) return;
    send(res, "OK");
  }),
);

// Anything else a firmware may probe (registry, push, ping...)
router.all(
  "*",
  handler(async (req, res) => {
    const device = await requireDevice(req, res);
    if (!device) return;
    send(res, "OK");
  }),
);

module.exports = router;
