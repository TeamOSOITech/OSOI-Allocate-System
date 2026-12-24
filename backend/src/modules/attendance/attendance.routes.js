// src/modules/attendance/attendance.routes.js
const router = require("express").Router();
const { authenticate } = require("../../middlewares/auth");
const { requireAnyPermission, authorize } = require("../../middlewares/rbac");
const {
  listAttendance,
  bulkMarkAttendance,
  liveAttendance,
  listDevices,
  myAttendance,
  myAttendanceStats,
  getAttendanceSettings,
  updateAttendanceSettings,
} = require("./attendance.controller");

router.use(authenticate);

// Viewing today's grid — any authenticated user (Dashboard/Smart Auto
// Allocation both need to know who's present).
router.get("/", listAttendance);

// Shift timings / break / grace / weekly-off for the organization.
// Everyone can read them (the page needs them); only the Global Admin edits.
router.get("/settings", getAttendanceSettings);
router.patch("/settings", authorize("SUPER_ADMIN"), updateAttendanceSettings);

// "My Attendance" page — the caller's own log + stats. Any authenticated
// user; data is always scoped to req.user (no employee id is accepted).
router.get("/me", myAttendance);
router.get("/me/stats", myAttendanceStats);

// Live punches from the eSSL machine: first IN / last OUT per employee.
router.get(
  "/live",
  requireAnyPermission("tasks.allocate.team", "tasks.allocate.org"),
  liveAttendance,
);

// Which machines are registered + when they last connected.
router.get(
  "/devices",
  requireAnyPermission("tasks.allocate.team", "tasks.allocate.org"),
  listDevices,
);

// Marking attendance feeds directly into allocation, so it uses the same
// permission as tasks.allocate — the same person who creates a Daily Work
// batch and runs Smart Auto Allocation is the one marking who's present.
router.post(
  "/bulk",
  requireAnyPermission("tasks.allocate.team", "tasks.allocate.org"),
  bulkMarkAttendance,
);

module.exports = router;
