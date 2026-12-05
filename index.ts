import express, { NextFunction, Request, Response } from "express";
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

const clientOrigin = process.env.CLIENT_URL ?? "http://localhost:3000";
app.use(cors({ origin: clientOrigin }));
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

if (bookingsCollection) {
  await bookingsCollection.createIndex(
    { studioId: 1, date: 1, startTime: 1 },
    {
      name: "active_booking_slot_unique",
      unique: true,
      partialFilterExpression: {
        status: { $in: ["Pending", "Confirmed"] },
      },
    },
  );
}

interface AuthenticatedRequest extends Request {
  user?: {
    email: string;
  };
}

const verifyToken = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
) => {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    return res.status(401).send({ msg: "Unauthorized" });
  }
  const token = authHeader.split(" ")[1];
  if (!token) {
    return res.status(403).send({ msg: "Unauthorized" });
  }

  const JWKS = createRemoteJWKSet(
    new URL(`${clientOrigin}/api/auth/jwks`),
  );

  try {
    const { payload } = await jwtVerify(token, JWKS);
    if (typeof payload.email !== "string") {
      return res.status(403).send({ msg: "Invalid token claims" });
    }
    req.user = { email: payload.email.toLowerCase() };
    next();
  } catch {
    return res.status(403).send({ msg: "Invalid token" });
  }
};

app.post("/add-studio", verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const data = req.body as Record<string, unknown>;
  const defaultHours = getDefaultStudioHours();
  const openingTime =
    typeof data.openingTime === "string"
      ? data.openingTime
      : defaultHours.openingTime;
  const closingTime =
    typeof data.closingTime === "string"
      ? data.closingTime
      : defaultHours.closingTime;

  if (!isValidStudioHours(openingTime, closingTime)) {
    return res.status(400).send("Closing time must be later than opening time");
  }
  if (!studiosCollection) {
    return res.status(503).send("Studio database unavailable");
  }

  const result = await studiosCollection.insertOne({
    ...data,
    ownerEmail: req.user!.email,
    openingTime,
    closingTime,
  });
  res.status(201).send(result);
});

app.get("/studios", verifyToken, async (req: Request, res: Response) => {
  const authReq = req as AuthenticatedRequest;
  const filter =
    typeof req.query.ownerEmail === "string"
      ? { ownerEmail: authReq.user!.email }
      : {};
  const cursor = studiosCollection?.find(filter);
  const limit = Number(req.query.limit);
  if (cursor && Number.isInteger(limit) && limit > 0) {
    cursor.limit(Math.min(limit, 100));
  }
  const result = await cursor?.toArray();
  res.send(result);
});

app.get("/studio/:id", verifyToken, async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  if (!ObjectId.isValid(id)) {
    return res.status(400).send("Invalid studio ID");
  }
  const result = await studiosCollection?.findOne({ _id: new ObjectId(id) });
  if (!result) return res.status(404).send("Studio not found");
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

app.patch("/studio/:id", verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params as { id: string };
  if (!ObjectId.isValid(id)) {
    return res.status(400).send("Invalid studio ID");
  }
  const body = req.body as Record<string, unknown>;
  const updatedData: Record<string, unknown> = {};
  const allowedFields = [
    "title",
    "description",
    "location",
    "category",
    "imageUrl",
    "gallery",
    "hourlyRate",
    "securityDeposit",
    "amenities",
    "hostName",
    "openingTime",
    "closingTime",
  ];
  for (const field of allowedFields) {
    if (field in body) updatedData[field] = body[field];
  }
  if ("openingTime" in updatedData || "closingTime" in updatedData) {
    const studio = await studiosCollection?.findOne({
      _id: new ObjectId(id),
      ownerEmail: req.user!.email,
    });
    if (!studio) {
      return res.status(404).send("Studio not found");
    }

    const openingTime =
      typeof updatedData.openingTime === "string"
        ? updatedData.openingTime
        : typeof studio.openingTime === "string"
          ? studio.openingTime
          : getDefaultStudioHours().openingTime;
    const closingTime =
      typeof updatedData.closingTime === "string"
        ? updatedData.closingTime
        : typeof studio.closingTime === "string"
          ? studio.closingTime
          : getDefaultStudioHours().closingTime;
    if (!isValidStudioHours(openingTime, closingTime)) {
      return res.status(400).send("Closing time must be later than opening time");
    }
    updatedData.openingTime = openingTime;
    updatedData.closingTime = closingTime;
  }

  const result = await studiosCollection?.updateOne(
    {
      _id: new ObjectId(id),
      ownerEmail: req.user!.email,
    },
    { $set: updatedData },
  );
  if (!result?.matchedCount) {
    return res.status(404).send("Studio not found or you do not own it");
  }
  res.json(result);
});

app.delete("/studio/:id", verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params as { id: string };
  if (!ObjectId.isValid(id)) {
    return res.status(400).send("Invalid studio ID");
  }
  const result = await studiosCollection?.deleteOne({
    _id: new ObjectId(id),
    ownerEmail: req.user!.email,
  });
  if (!result?.deletedCount) {
    return res.status(404).send("Studio not found or you do not own it");
  }
  res.json(result);
});

app.patch("/booking/:id", verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params as { id: string };
  if (!ObjectId.isValid(id)) {
    return res.status(400).send("Invalid booking ID");
  }

  const result = await bookingsCollection?.updateOne(
    {
      _id: new ObjectId(id),
      bookerEmail: req.user!.email,
      status: "Pending",
    },
    { $set: { status: "Cancelled" } },
  );

  if (!result?.matchedCount) {
    return res.status(404).send("Pending booking not found");
  }

  res.send(result);
});

app.post("/booking", verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const data = req.body as Record<string, unknown>;

  if (!studiosCollection || !bookingsCollection) {
    return res.status(503).send("Studio or booking database unavailable");
  }

  if (!data?.studioId || !data?.date || !data?.startTime) {
    return res.status(400).send("Studio, date, and start time are required");
  }

  if (
    typeof data.studioId !== "string" ||
    typeof data.date !== "string" ||
    typeof data.startTime !== "string" ||
    !ObjectId.isValid(data.studioId) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(data.date)
  ) {
    return res.status(400).send("Valid studio, date, and start time are required");
  }

  const studio = await studiosCollection.findOne(
    { _id: new ObjectId(data.studioId) },
    { projection: { openingTime: 1, closingTime: 1 } },
  );
  if (!studio) {
    return res.status(404).send("Studio not found");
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
    return res.status(500).send("Studio has invalid opening hours");
  }

  if (!getHourlySlots(openingTime, closingTime).includes(data.startTime)) {
    return res.status(400).send("The selected time is outside studio booking hours");
  }

  const existingBookings = await bookingsCollection
    .find({
    studioId: data.studioId,
    date: data.date,
    status: { $in: ["Pending", "Confirmed"] },
    })
    .project<{ startTime: string }>({ startTime: 1, _id: 0 })
    .toArray();
  const requestedStart =
    Number(data.startTime.slice(0, 2)) * 60 +
    Number(data.startTime.slice(3, 5));
  const overlaps = existingBookings.some((booking) => {
    const bookedStart =
      Number(booking.startTime.slice(0, 2)) * 60 +
      Number(booking.startTime.slice(3, 5));
    return requestedStart < bookedStart + 60 && bookedStart < requestedStart + 60;
  });

  if (overlaps) {
    return res.status(409).send("This studio time is already booked");
  }

  try {
    const result = await bookingsCollection.insertOne({
      ...data,
      bookerEmail: req.user!.email,
      status: "Pending",
      bookedAt: new Date(),
    });
    return res.status(201).send(result);
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === 11000
    ) {
      return res.status(409).send("This studio time is already booked");
    }
    throw error;
  }
});

app.get("/bookings", verifyToken, async (req: AuthenticatedRequest, res: Response) => {
  const result = await bookingsCollection
    ?.find({ bookerEmail: req.user!.email })
    .toArray();
  res.send(result);
});

app.get("/", (req: Request, res: Response) => {
  res.send("Hello World!");
});

app.listen(port, () => {
  console.log(`Example app listening on port ${port}`);
});

export default app;
