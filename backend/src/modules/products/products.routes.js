const express = require("express");
const multer = require("multer");
const router = express.Router();
const productController = require("./products.controller");
const productService = require("./products.service");
const { authenticate } = require("../../middlewares/auth");
const { denyRoles } = require("../../middlewares/denyRoles");
const { requireAnyPermission } = require("../../middlewares/rbac");
const {
  approvalGate,
  bulkApprovalGate,
} = require("../../middlewares/approvalGate");

// SECURITY FIX (Finding #16): no fileFilter or size limit previously —
// restricted to the spreadsheet types this endpoint actually parses,
// with a 10MB cap (mirrors clients.routes.js / subclients.routes.js).
// Kept as disk storage (dest) rather than memoryStorage since
// products.controller.js's bulkUploadProducts reads req.file.path.
const path = require("path");
const upload = multer({
  dest: "uploads/",
  fileFilter: (req, file, cb) => {
    // SECURITY FIX: dropped ".xls" — same reasoning as
    // clients.routes.js (src/utils/parseSpreadsheet.js only reads
    // .xlsx/.csv).
    const allowed = [".xlsx", ".csv"];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error("Only .xlsx or .csv files are allowed"));
    }
  },
  limits: { fileSize: 10 * 1024 * 1024 },
});

// FIX: this entire router previously had ZERO authentication.
router.use(authenticate);

// "Products" here = task catalog per client — everyone needs to read
// this to allocate/report against it.
router.get("/", productController.getAllProducts);
// Must stay ABOVE "/:id" or "bulk" gets treated as an id.
router.get(
  "/bulk/template",
  requireAnyPermission("products.manage"),
  productController.downloadBulkProductTemplate,
);
// Also above "/:id", for the same reason.
router.get(
  "/duties",
  requireAnyPermission("tasks.amend", "tasks.amend_time", "products.manage"),
  productController.getDutyOptions,
);
// Designation -> duties, for the "Add duties of a designation" picker. Above "/:id" too.
router.get(
  "/duties/designations",
  requireAnyPermission("tasks.amend", "tasks.amend_time", "products.manage"),
  productController.getDesignationDuties,
);
// Standalone duties list: add / list / remove. All above "/:id".
router.get(
  "/duties/master",
  requireAnyPermission("tasks.amend", "tasks.amend_time", "products.manage"),
  productController.listDutyMaster,
);
router.post(
  "/duties/master",
  requireAnyPermission("products.manage"),
  productController.createDuties,
);
router.delete(
  "/duties/master/:id",
  requireAnyPermission("products.manage"),
  productController.deleteDuty,
);
router.get("/:id", productController.getProductById);

// PERMISSIONS: create/bulk-upload/delete now use the "products.manage"
// permission code (see src/config/permissions.js) instead of a
// hardcoded SUPER_ADMIN-only check — Process Lead, Ops Manager, Audit
// Manager, and Super Admin all hold this permission.
//
// APPROVAL: approvalGate("SERVICE_CREATE") sits right after the
// permission check. Process Lead holds "products.manage" (so it passes
// requireAnyPermission above) but every one of ITS create/update/delete
// calls gets intercepted here and filed as a pending approval instead of
// reaching productController — see src/middlewares/approvalGate.js and
// APPROVAL_RULES in permissions.js. Ops Manager / Audit Manager / Super
// Admin are not in SERVICE_CREATE's requestedBy list, so the gate is a
// no-op for them and they act immediately, same as before.
router.post(
  "/",
  requireAnyPermission("products.manage"),
  denyRoles("PROCESS_LEAD"),
  approvalGate("SERVICE_CREATE"),
  productController.createProduct,
);
// APPROVAL: Process Lead's bulk upload now goes through the same
// Ops-Manager approval flow as single create (SERVICE_CREATE above) —
// see SERVICE_BULK_CREATE in src/config/permissions.js and
// bulkApprovalGate() in src/middlewares/approvalGate.js. Ops Manager /
// Audit Manager / Super Admin are unaffected and still create directly.
router.post(
  "/bulk/upload",
  requireAnyPermission("products.manage"),
  denyRoles("PROCESS_LEAD"),
  upload.single("file"),
  bulkApprovalGate("SERVICE_BULK_CREATE", (file) =>
    productController.parseProductBulkRows(file.path),
  ),
  productController.bulkUploadProducts,
);

// "Can amend existing verticals and tasks" / "amend time taken for a task"
// — Ops Manager or Super Admin already had this via tasks.amend /
// tasks.amend_time. products.manage is added alongside so Process Lead
// and Audit Manager (who don't hold tasks.amend) can edit too.
router.put(
  "/:id",
  requireAnyPermission("tasks.amend", "tasks.amend_time", "products.manage"),
  denyRoles("PROCESS_LEAD"),
  approvalGate("SERVICE_UPDATE", { includeParamsId: true }),
  productController.updateProduct,
);

// Delete now uses "products.manage" instead of a hardcoded
// SUPER_ADMIN-only check.
// NEW: resolveExtraPayload looks up the product's own name before the
// approval_requests row is created (see the matching comment in
// clients.routes.js's CLIENT_DELETE route) — stored as `product_name`
// to match the field payloadEntityName() looks for on the frontend.
router.delete(
  "/:id",
  requireAnyPermission("products.manage"),
  denyRoles("PROCESS_LEAD"),
  approvalGate("SERVICE_DELETE", {
    includeParamsId: true,
    resolveExtraPayload: async (req) => {
      const product = await productService.getProductById(
        Number(req.params.id),
        req.user.organizationId,
      );
      return product ? { product_name: product.product_name } : {};
    },
  }),
  productController.deleteProduct,
);

module.exports = router;
