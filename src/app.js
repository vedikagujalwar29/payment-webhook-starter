const express = require("express");
const paymentWebhookRouter = require("./routes/paymentWebhook");

const app = express();

app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = Buffer.from(buf);
  }
}));
app.use("/webhooks", paymentWebhookRouter);

app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok" });
});

app.use((err, req, res, next) => {
  console.error("Unhandled application error:", err.message);
  res.status(500).json({ error: "Internal server error" });
});

module.exports = app;
