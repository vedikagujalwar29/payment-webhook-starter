require("dotenv").config();

const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const app = require("./app");

const PORT = process.env.PORT || 3000;

async function start() {
  let memoryServer;

  try {
    let mongoUri = process.env.MONGODB_URI;

    // Beginner-friendly default: no separate MongoDB installation is needed.
    if (!mongoUri) {
      memoryServer = await MongoMemoryServer.create();
      mongoUri = memoryServer.getUri();
      console.log("Using temporary in-memory MongoDB for this demo.");
    }

    await mongoose.connect(mongoUri);
    console.log("Connected to MongoDB.");

    const server = app.listen(PORT, () => {
      console.log(`API listening at http://localhost:${PORT}`);
    });

    const shutdown = async () => {
      server.close(async () => {
        await mongoose.disconnect();
        if (memoryServer) await memoryServer.stop();
        process.exit(0);
      });
    };

    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error("Could not start application:", error);
    process.exit(1);
  }
}

start();
