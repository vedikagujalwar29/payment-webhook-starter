const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");
const request = require("supertest");
const app = require("../src/app");
const PaymentEvent = require("../src/models/PaymentEvent");

let mongoServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  await PaymentEvent.init(); // Ensure the unique index exists before duplicate tests.
});

beforeEach(async () => {
  await PaymentEvent.deleteMany({});
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongoServer) await mongoServer.stop();
});

describe("POST /webhooks/payment", () => {
  test("accepts a valid first-time event", async () => {
    const response = await request(app)
      .post("/webhooks/payment")
      .send({ id: "evt_1001", type: "payment.succeeded", data: { amount: 2500 } });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      received: true,
      duplicate: false,
      eventId: "evt_1001"
    });
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });

  test("rejects a request missing the event id", async () => {
    const response = await request(app)
      .post("/webhooks/payment")
      .send({ type: "payment.succeeded" });

    expect(response.status).toBe(400);
    expect(await PaymentEvent.countDocuments()).toBe(0);
  });

  test("records an identical repeated delivery as a duplicate", async () => {
    const event = {
      id: "evt_duplicate",
      type: "payment.succeeded",
      data: { amount: 2500 }
    };

    const first = await request(app).post("/webhooks/payment").send(event);
    const second = await request(app).post("/webhooks/payment").send(event);

    expect(first.status).toBe(200);

    // This assertion describes the intended behaviour and will fail initially.
    // Fix the controller so duplicate deliveries return 200 with duplicate:true.
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(await PaymentEvent.countDocuments()).toBe(1);
  });
});
