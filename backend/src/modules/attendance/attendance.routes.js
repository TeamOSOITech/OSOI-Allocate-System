// src/modules/attendance/attendance.routes.js
const router = require("express").Router();
const { authenticate } = require("../../middlewares/auth");
const { requireAnyPermission } = require("../../middlewares/rbac");
const {
  listAttendance,
  bulkMarkAttendance,
  liveAttendance,
  listDevices,
} = require("./attendance.controller");

router.use(authenticate);

// Viewing today's grid — any authenticated user (Dashboard/Smart Auto
// Allocation both need to know who's present).
router.get("/", listAttendance);

// Live punches from the eSSL machine: first IN / last OUT per employee.
router.get("/live", liveAttendance);

// Which machines are registered + when they last connected.
router.get("/devices", listDevices);

// Marking attendance feeds directly into allocation, so it uses the same
// permission as tasks.allocate — the same person who creates a Daily Work
// batch and runs Smart Auto Allocation is the one marking who's present.
router.post(
  "/bulk",
  requireAnyPermission("tasks.allocate.team", "tasks.allocate.org"),
  bulkMarkAttendance,
);

module.exports = router;
