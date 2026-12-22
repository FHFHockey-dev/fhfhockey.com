import adminOnly from "utils/adminOnlyMiddleware";

// The database still calls this route for each new line combination (trigger after_line_combo_insert). The lineup
// screenshots it used to take for Discord were retired; the fixed answer keeps that call harmless until the trigger goes.
export default adminOnly(async (_req, res) => {
  return res.status(200).json({
    success: true,
    status: "skipped",
    reason: "line_combo_webhook_parked"
  });
});
