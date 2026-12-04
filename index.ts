import express, { Request, Response } from "express";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import cors from "cors";
import {
  getDefaultStudioHours,
  getHourlySlots,
  isValidStudioHours,
} from "./availability.js";
import { createRemoteJWKSet, jwtVerify } from "jose";
const app = express();
const port = 8000;

app.use(cors());
app.use(express.json());

const client = new MongoClient(process.env.MONGODB_URI as string);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const mongoClient = await connectToMongoDB();
const db = mongoClient?.db("StudioSpace");
const studiosCollection = db?.collection("studios");
const bookingsCollection = db?.collection("bookings");

const verifyToken = async (req: Request, res: Response, next: () => void) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return res.status(401).send({ msg: "Unauthorized" });
  }
  const token = authHeader.split(" ")[1];
  if (!token) {
    return res.status(403).send({ msg: "Unauthorizer" });
  }

  const JWKS = createRemoteJWKSet(
    new URL(`http://localhost:3000/api/auth/jwks`),
  );

  try {
    const { payload } = await jwtVerify(token, JWKS);
    next();
  } catch (err) {
    return res.status(403).send({ msg: "Invalid token" });
  }
};

app.post("/add-studio", verifyToken, async (req: Request, res: Response) => {
  const data = req.body;
  const defaultHours = getDefaultStudioHours();
  const openingTime = data.openingTime ?? defaultHours.openingTime;
  const closingTime = data.closingTime ?? defaultHours.closingTime;

  if (!isValidStudioHours(openingTime, closingTime)) {
    res.status(400).send("Closing time must be later than opening time");
    return;
  }

  const result = await studiosCollection?.insertOne({
    ...data,
    openingTime,
    closingTime,
  });
  res.send(result);
});

app.get("/studios", verifyToken, async (req: Request, res: Response) => {
  const result = await studiosCollection?.find().toArray();
  res.send(result);
});

app.get("/studio/:id", verifyToken, async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const result = await studiosCollection?.findOne({ _id: new ObjectId(id) });
  res.send(result);
});

app.get("/studio/:id/availability", async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const { date } = req.query;

  if (!ObjectId.isValid(id)) {
    res.status(400).send("Invalid studio ID");
    return;
  }

  if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    res.status(400).send("A valid date is required");
    return;
  }

  if (!studiosCollection || !bookingsCollection) {
    res.status(503).send("Studio or booking database unavailable");
    return;
  }

  const studio = await studiosCollection.findOne(
    { _id: new ObjectId(id) },
    { projection: { openingTime: 1, closingTime: 1 } },
  );
  if (!studio) {
    res.status(404).send("Studio not found");
    return;
  }

  const openingTime =
    typeof studio.openingTime === "string"
      ? studio.openingTime
      : getDefaultStudioHours().openingTime;
  const closingTime =
    typeof studio.closingTime === "string"
      ? studio.closingTime
      : getDefaultStudioHours().closingTime;
  if (!isValidStudioHours(openingTime, closingTime)) {
    res.status(500).send("Studio has invalid opening hours");
    return;
  }

  const bookings = await bookingsCollection
    .find({
      studioId: id,
      date,
      status: { $in: ["Pending", "Confirmed"] },
    })
    .project<{ startTime: string }>({ startTime: 1, _id: 0 })
    .toArray();
  const bookedTimes = new Set(bookings.map((booking) => booking.startTime));
  const dailySlots = getHourlySlots(openingTime, closingTime);

  res.json({
    openingTime,
    closingTime,
    availableSlots: dailySlots.filter((slot) => !bookedTimes.has(slot)),
  });
});

app.patch("/studio/:id", verifyToken, async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const updatedData = req.body;
  if ("openingTime" in updatedData || "closingTime" in updatedData) {
    const studio = await studiosCollection?.findOne({
      _id: new ObjectId(id),
    });
    if (!studio) {
      res.status(404).send("Studio not found");
      return;
    }

    const openingTime =
      updatedData.openingTime ??
      studio.openingTime ??
      getDefaultStudioHours().openingTime;
    const closingTime =
      updatedData.closingTime ??
      studio.closingTime ??
      getDefaultStudioHours().closingTime;
    if (!isValidStudioHours(openingTime, closingTime)) {
      res.status(400).send("Closing time must be later than opening time");
      return;
    }
    updatedData.openingTime = openingTime;
    updatedData.closingTime = closingTime;
  }

  const result = await studiosCollection?.updateOne(
    {
      _id: new ObjectId(id),
    },
    { $set: updatedData },
  );
  res.json(result);
});

app.delete("/studio/:id", verifyToken, async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const result = await studiosCollection?.deleteOne({ _id: new ObjectId(id) });
  res.json(result);
});

app.patch("/booking/:id", async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  if (!ObjectId.isValid(id)) {
    res.status(400).send("Invalid booking ID");
    return;
  }

  const result = await bookingsCollection?.updateOne(
    { _id: new ObjectId(id), status: "Pending" },
    { $set: { status: "Cancelled" } },
  );

  if (!result?.matchedCount) {
    res.status(404).send("Pending booking not found");
    return;
  }

  res.send(result);
});

app.post("/booking", async (req: Request, res: Response) => {
  const data = req.body;

  if (!studiosCollection || !bookingsCollection) {
    res.status(503).send("Studio or booking database unavailable");
    return;
  }

  if (!data?.studioId || !data?.date || !data?.startTime) {
    res.status(400).send("Studio, date, and start time are required");
    return;
  }

  if (!ObjectId.isValid(data.studioId)) {
    res.status(400).send("Invalid studio ID");
    return;
  }

  const studio = await studiosCollection.findOne(
    { _id: new ObjectId(data.studioId) },
    { projection: { openingTime: 1, closingTime: 1 } },
  );
  if (!studio) {
    res.status(404).send("Studio not found");
    return;
  }

  const defaultHours = getDefaultStudioHours();
  const openingTime =
    typeof studio.openingTime === "string"
      ? studio.openingTime
      : defaultHours.openingTime;
  const closingTime =
    typeof studio.closingTime === "string"
      ? studio.closingTime
      : defaultHours.closingTime;
  if (!isValidStudioHours(openingTime, closingTime)) {
    res.status(500).send("Studio has invalid opening hours");
    return;
  }

  if (!getHourlySlots(openingTime, closingTime).includes(data.startTime)) {
    res.status(400).send("The selected time is outside studio booking hours");
    return;
  }

  const existingBooking = await bookingsCollection.findOne({
    studioId: data.studioId,
    date: data.date,
    startTime: data.startTime,
    status: { $in: ["Pending", "Confirmed"] },
  });

  if (existingBooking) {
    res.status(409).send("This studio time is already booked");
    return;
  }

  const result = await bookingsCollection.insertOne({
    ...data,
    status: "Pending",
  });
  res.status(201).send(result);
});

app.get("/bookings", verifyToken, async (req: Request, res: Response) => {
  const result = await bookingsCollection?.find().toArray();
  res.send(result);
});

app.get("/", (req: Request, res: Response) => {
  res.send("Hello World!");
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});

export default app;
