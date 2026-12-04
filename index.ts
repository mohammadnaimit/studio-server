import express, { Request, Response } from "express";
import { MongoClient, ObjectId } from "mongodb";
import "dotenv/config";
import cors from "cors";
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

app.post("/add-studio", async (req: Request, res: Response) => {
  const data = req.body;
  const result = await studiosCollection?.insertOne(data);
  res.send(result);
});

app.get("/studios", async (req: Request, res: Response) => {
  const result = await studiosCollection?.find().toArray();
  res.send(result);
});

app.get("/studio/:id", async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const result = await studiosCollection?.findOne({ _id: new ObjectId(id) });
  res.send(result);
});

app.patch("/studio/:id", async (req: Request, res: Response) => {
  const { id } = req.params as { id: string };
  const updatedData = req.body;
  const result = await studiosCollection?.updateOne(
    {
      _id: new ObjectId(id),
    },
    { $set: updatedData },
  );
  res.json(result);
});

app.delete("/studio/:id", async (req: Request, res: Response) => {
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
    {_id: new ObjectId(id), status: "Pending"},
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
  const result = await bookingsCollection?.insertOne(data);
  res.send(result);
});

app.get("/bookings", async (req: Request, res: Response) => {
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