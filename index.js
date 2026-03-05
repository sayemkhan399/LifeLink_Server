const express = require("express");
const cors = require("cors");
const multer = require("multer");
const dotenv = require("dotenv");
const { MongoClient, ServerApiVersion, ObjectId } = require("mongodb");
const http = require("http");
const { Server } = require("socket.io");

dotenv.config();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"],
  },
});

app.use(cors());
app.use(express.json());
app.use("/uploads", express.static("uploads"));

const uri = `mongodb+srv://${process.env.db_user}:${process.env.db_password}@cluster0.jwuropt.mongodb.net/?appName=Cluster0`;

const client = new MongoClient(uri, {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

let userCollection;
let requestCollection;
let chatCollection;
let notificationCollection;
let inventoryCollection;
let appointmentCollection;
let donorRecordCollection;
let emergencyModeCollection;
let emergencyRequestCollection;
let staffVerificationCollection;
let activityLogCollection;

async function connectDB() {
  await client.connect();
  const db = client.db("LifeLink");
  userCollection = db.collection("user");
  requestCollection = db.collection("requests");
  chatCollection = db.collection("chats");
  notificationCollection = db.collection("notifications");
  inventoryCollection = db.collection("inventory");
  appointmentCollection = db.collection("appointments");
  donorRecordCollection = db.collection("donorRecords");
  emergencyModeCollection = db.collection("emergencyMode");
  emergencyRequestCollection = db.collection("emergencyRequests");
  staffVerificationCollection = db.collection("staffVerifications");
  activityLogCollection = db.collection("activityLog");

  // Initialize blood inventory if not exists
  const existingInventory = await inventoryCollection.findOne({});
  if (!existingInventory) {
    await inventoryCollection.insertOne({
      type: "blood_stock",
      stocks: {
        "A+": { units: 0, threshold: 10 },
        "A-": { units: 0, threshold: 5 },
        "B+": { units: 0, threshold: 10 },
        "B-": { units: 0, threshold: 5 },
        "AB+": { units: 0, threshold: 5 },
        "AB-": { units: 0, threshold: 3 },
        "O+": { units: 0, threshold: 15 },
        "O-": { units: 0, threshold: 10 },
      },
      updatedAt: new Date(),
    });
  }

  // Initialize emergency mode settings if not exists
  const existingEmergency = await emergencyModeCollection.findOne({});
  if (!existingEmergency) {
    await emergencyModeCollection.insertOne({
      active: false,
      message: "",
      targetBloodTypes: [],
      activatedBy: null,
      activatedAt: null,
      createdAt: new Date(),
    });
  }

  console.log("MongoDB connected");
}
connectDB();

const storage = multer.diskStorage({
  destination: "uploads/",
  filename: (req, file, cb) => {
    cb(null, Date.now() + "-" + file.originalname);
  },
});
const upload = multer({ storage });
const uploadFields = upload.fields([
  { name: "image", maxCount: 1 },
  { name: "nationalId", maxCount: 1 },
  { name: "medicalId", maxCount: 1 },
]);

// -------------------- CREATE USER --------------------
app.post("/user", uploadFields, async (req, res) => {
  try {
    const { email, name, mobile, bloodType, address, medicalName, role } =
      req.body;
    if (!email) return res.status(400).json({ message: "Email required" });

    const emailLower = email.toLowerCase().trim();
    const exists = await userCollection.findOne({ email: emailLower });
    if (exists) return res.status(409).json({ message: "User already exists" });

    // For medical staff, ensure unique hospital/facility name
    if (role === "medical") {
      if (!medicalName || !medicalName.trim()) {
        return res.status(400).json({
          message: "Hospital/Facility name is required for medical staff",
        });
      }

      const existingMedical = await userCollection.findOne({
        role: "medical",
        medicalName: { $regex: `^${medicalName.trim()}$`, $options: "i" },
      });

      if (existingMedical) {
        return res.status(409).json({
          message:
            "A medical staff account already exists for this hospital/facility. Each hospital can only have one staff account.",
        });
      }
    }

    const imageFile = req.files?.image?.[0];
    const nationalIdFile = req.files?.nationalId?.[0];
    const medicalIdFile = req.files?.medicalId?.[0];

    const user = {
      email: emailLower,
      name: name || null,
      mobile: mobile || null,
      bloodType: bloodType || null,
      address: address || null,
      medicalName: medicalName?.trim() || null,
      role: role || "user",
      img: imageFile ? `/uploads/${imageFile.filename}` : null,
      // Medical staff verification fields
      nationalId: nationalIdFile ? `/uploads/${nationalIdFile.filename}` : null,
      medicalIdImg: medicalIdFile ? `/uploads/${medicalIdFile.filename}` : null,
      verified: role === "medical" ? false : true,
      verificationStatus: role === "medical" ? "pending" : "approved",
      createdAt: new Date(),
    };

    const result = await userCollection.insertOne(user);

    // If medical staff, also log a staff verification request
    if (role === "medical") {
      await staffVerificationCollection.insertOne({
        userId: result.insertedId,
        email: emailLower,
        name: name || null,
        medicalName: medicalName?.trim() || null,
        mobile: mobile || null,
        address: address || null,
        img: user.img,
        nationalId: user.nationalId,
        medicalIdImg: user.medicalIdImg,
        status: "pending",
        submittedAt: new Date(),
        reviewedAt: null,
        reviewedBy: null,
        reviewNote: null,
      });

      // Log activity
      await activityLogCollection.insertOne({
        type: "staff_signup",
        email: emailLower,
        name: name || null,
        medicalName: medicalName?.trim() || null,
        description: `New medical staff signup request from ${name || emailLower}`,
        createdAt: new Date(),
      });
    }

    res.status(201).json({ ...user, _id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get("/user", async (req, res) => {
  const users = await userCollection.find().toArray();
  res.json(users);
});

// Check if hospital/facility name is available
app.get("/user/check-hospital/:name", async (req, res) => {
  try {
    const hospitalName = req.params.name.trim();
    if (!hospitalName) {
      return res.status(400).json({ message: "Hospital name required" });
    }

    const existingMedical = await userCollection.findOne({
      role: "medical",
      medicalName: { $regex: `^${hospitalName}$`, $options: "i" },
    });

    res.json({
      available: !existingMedical,
      message: existingMedical
        ? "This hospital/facility already has a registered staff account"
        : "Hospital name is available",
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put("/user/update", uploadFields, async (req, res) => {
  try {
    const email = req.body.email?.trim().toLowerCase();

    if (!email) {
      return res.status(400).json({ message: "Email required" });
    }

    // Get current user to check role
    const currentUser = await userCollection.findOne({
      email: { $regex: `^${email}$`, $options: "i" },
    });

    // If user is medical staff and trying to change medicalName, validate uniqueness
    if (currentUser?.role === "medical" && req.body.medicalName) {
      const newMedicalName = req.body.medicalName.trim();
      if (newMedicalName && newMedicalName !== currentUser.medicalName) {
        const existingMedical = await userCollection.findOne({
          role: "medical",
          medicalName: { $regex: `^${newMedicalName}$`, $options: "i" },
          email: { $ne: email },
        });

        if (existingMedical) {
          return res.status(409).json({
            message:
              "This hospital/facility name is already taken by another staff account",
          });
        }
      }
    }

    const updateData = {
      name: req.body.name || null,
      mobile: req.body.mobile || null,
      bloodType: req.body.bloodType || null,
      address: req.body.address || null,
      // role is intentionally excluded - it should never change after account creation
      lastDonated: req.body.lastDonated || null,
      medicalName: req.body.medicalName?.trim() || null,
    };

    if (req.files?.image?.[0]) {
      updateData.img = `/uploads/${req.files.image[0].filename}`;
    }

    const updatedUser = await userCollection.findOneAndUpdate(
      { email: { $regex: `^${email}$`, $options: "i" } },
      { $set: updateData },
      { returnDocument: "after" },
    );

    const user = updatedUser?.value || updatedUser;
    if (!user) {
      return res.status(200).json({
        message:
          "Profile updated, but email was not found exactly in DB (minor mismatch ignored)",
      });
    }

    res.status(200).json({ message: "Profile Updated", user: user });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- BLOOD REQUEST ENDPOINTS --------------------

// Create blood request
app.post("/request", async (req, res) => {
  try {
    const { fromEmail, toEmail, message } = req.body;
    if (!fromEmail || !toEmail) {
      return res.status(400).json({ message: "Both emails required" });
    }

    const fromUser = await userCollection.findOne({
      email: fromEmail.toLowerCase(),
    });
    const toUser = await userCollection.findOne({
      email: toEmail.toLowerCase(),
    });

    if (!fromUser || !toUser) {
      return res.status(404).json({ message: "User not found" });
    }

    // Don't allow requests to guest donors
    if (toUser.role === "donor") {
      return res
        .status(400)
        .json({ message: "Cannot send request to guest donors" });
    }

    const request = {
      fromEmail: fromEmail.toLowerCase(),
      fromName:
        fromUser.name ||
        (fromUser.role === "medical" ? "Medical Staff" : "User"),
      fromRole: fromUser.role || "user",
      fromImg: fromUser.img,
      fromMedicalName: fromUser.medicalName || null,
      toEmail: toEmail.toLowerCase(),
      toName:
        toUser.name || (toUser.role === "medical" ? "Medical Staff" : "User"),
      toRole: toUser.role || "user",
      toImg: toUser.img,
      toMedicalName: toUser.medicalName || null,
      message: message || "I need blood urgently",
      status: "pending", // pending, accepted, completed, cancelled
      createdAt: new Date(),
    };

    const result = await requestCollection.insertOne(request);

    // Create notification for recipient
    const senderName =
      fromUser.role === "medical" && fromUser.medicalName
        ? fromUser.medicalName
        : fromUser.name ||
          (fromUser.role === "medical" ? "Medical Staff" : "User");
    const notification = {
      userId: toEmail.toLowerCase(),
      type: "request",
      requestId: result.insertedId,
      fromEmail: fromEmail.toLowerCase(),
      fromName: senderName,
      message: `${senderName} sent you a blood request`,
      read: false,
      createdAt: new Date(),
    };
    await notificationCollection.insertOne(notification);

    // Emit real-time notification
    io.emit("notification", { userId: toEmail.toLowerCase(), notification });

    res.status(201).json({ ...request, _id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get ALL requests (admin)
app.get("/request/all", async (req, res) => {
  try {
    const requests = await requestCollection
      .find()
      .sort({ createdAt: -1 })
      .toArray();
    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get requests for a user
app.get("/request/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const requests = await requestCollection
      .find({
        $or: [{ fromEmail: email }, { toEmail: email }],
      })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Accept request
app.put("/request/:id/accept", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await requestCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status: "accepted", acceptedAt: new Date() } },
      { returnDocument: "after" },
    );

    const updatedRequest = result?.value || result;
    if (updatedRequest) {
      // Notify the requester
      const notification = {
        userId: updatedRequest.fromEmail,
        type: "accepted",
        requestId: updatedRequest._id,
        fromEmail: updatedRequest.toEmail,
        fromName: updatedRequest.toName,
        message: `${updatedRequest.toName} accepted your blood request`,
        read: false,
        createdAt: new Date(),
      };
      await notificationCollection.insertOne(notification);
      io.emit("notification", {
        userId: updatedRequest.fromEmail,
        notification,
      });
      io.emit("requestAccepted", updatedRequest);
    }

    res.json(updatedRequest);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cancel request
app.put("/request/:id/cancel", async (req, res) => {
  try {
    const { id } = req.params;
    const result = await requestCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status: "cancelled", cancelledAt: new Date() } },
      { returnDocument: "after" },
    );

    const updatedRequest = result?.value || result;
    // Delete associated chat messages and notification
    if (updatedRequest) {
      await chatCollection.deleteMany({ requestId: id });
      await notificationCollection.deleteMany({ requestId: new ObjectId(id) });
      io.emit("requestCancelled", { requestId: id });
      // Notify the other user that notification was deleted
      io.emit("notificationDeleted", { requestId: id });
    }

    res.json(updatedRequest);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reject request
app.put("/request/:id/reject", async (req, res) => {
  try {
    const { id } = req.params;

    // First get the request before deleting
    const existingRequest = await requestCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!existingRequest) {
      return res.status(404).json({ error: "Request not found" });
    }

    // Create notification for requester before deleting the request
    const notification = {
      userId: existingRequest.fromEmail,
      type: "rejected",
      fromEmail: existingRequest.toEmail,
      fromName: existingRequest.toName,
      message: `${existingRequest.toName} rejected your blood request`,
      read: false,
      createdAt: new Date(),
    };
    await notificationCollection.insertOne(notification);

    // Emit notification to requester
    io.emit("notification", {
      userId: existingRequest.fromEmail,
      notification,
    });

    // Delete the request and any chat messages
    await requestCollection.deleteOne({ _id: new ObjectId(id) });
    await chatCollection.deleteMany({ requestId: id });

    // Emit event to update UI
    io.emit("requestRejected", { requestId: id });

    res.json({ message: "Request rejected and deleted", notification });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Complete request (donation done)
app.put("/request/:id/complete", async (req, res) => {
  try {
    const { id } = req.params;
    console.log(`\n=== COMPLETING REQUEST ${id} ===`);

    // First check if the request exists at all
    const existingRequest = await requestCollection.findOne({
      _id: new ObjectId(id),
    });
    console.log(`Request exists:`, existingRequest ? "YES" : "NO");
    if (existingRequest) {
      console.log(`Current status: ${existingRequest.status}`);
      console.log(
        `From: ${existingRequest.fromEmail}, To: ${existingRequest.toEmail}`,
      );
    } else {
      console.log(`Request with ID ${id} not found in database`);
      return res.status(404).json({ error: "Request not found" });
    }

    // Only update if not already completed
    if (existingRequest.status === "completed") {
      console.log(
        `Request already completed at ${existingRequest.completedAt}`,
      );
      return res.status(400).json({ error: "Request already completed" });
    }

    const result = await requestCollection.findOneAndUpdate(
      { _id: new ObjectId(id) },
      { $set: { status: "completed", completedAt: new Date() } },
      { returnDocument: "after" },
    );

    // Handle both old (.value) and new MongoDB driver return formats
    const requestData = result?.value || result || existingRequest;
    console.log(`Request updated:`, requestData ? "YES" : "NO");

    // Delete associated chat messages and update donor's lastDonated
    if (requestData) {
      await chatCollection.deleteMany({ requestId: id });

      // Update lastDonated for the donor (toEmail - the person who donated)
      const today = new Date().toISOString().split("T")[0]; // Format: YYYY-MM-DD
      const donorEmail = requestData.toEmail.toLowerCase();

      console.log(`Updating donor: ${donorEmail} with date: ${today}`);

      // First check if user exists
      const existingUser = await userCollection.findOne({ email: donorEmail });
      console.log(`User exists:`, existingUser ? "YES" : "NO");
      if (existingUser) {
        console.log(`Current lastDonated:`, existingUser.lastDonated);
      }

      const updateResult = await userCollection.updateOne(
        { email: donorEmail },
        { $set: { lastDonated: today } },
      );

      console.log(
        `Update result - Matched: ${updateResult.matchedCount}, Modified: ${updateResult.modifiedCount}`,
      );

      // Verify the update
      const updatedUser = await userCollection.findOne({ email: donorEmail });
      if (updatedUser) {
        console.log(`New lastDonated:`, updatedUser.lastDonated);
      }
      console.log(`=== COMPLETE ===\n`);

      io.emit("requestCompleted", {
        requestId: id,
        donorEmail: donorEmail,
        lastDonated: today,
      });
    }

    res.json(requestData);
  } catch (err) {
    console.error(`Error completing request:`, err);
    res.status(500).json({ error: err.message });
  }
});

// Get chat messages for a request
app.get("/chat/:requestId", async (req, res) => {
  try {
    const { requestId } = req.params;
    const messages = await chatCollection
      .find({ requestId })
      .sort({ createdAt: 1 })
      .toArray();
    res.json(messages);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mark a notification as responded (used for broadcast notifications)
app.post("/notification/:id/respond", async (req, res) => {
  try {
    const { id } = req.params;
    const notif = await notificationCollection.findOne({
      _id: new ObjectId(id),
    });
    if (!notif)
      return res.status(404).json({ message: "Notification not found" });

    // Check if broadcast is already full
    if (notif.broadcastId && notif.unitsNeeded > 0) {
      const alreadyResponded = await notificationCollection.countDocuments({
        broadcastId: notif.broadcastId,
        responded: true,
      });
      if (alreadyResponded >= notif.unitsNeeded) {
        return res.status(400).json({
          message: `This request is already fulfilled (${alreadyResponded}/${notif.unitsNeeded} slots filled). No more donors needed.`,
        });
      }
    }

    // Check if this donor is already committed to a DIFFERENT emergency/broadcast
    const escaped = notif.userId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const existingCommitment = await notificationCollection.findOne({
      userId: { $regex: `^${escaped}$`, $options: "i" },
      type: { $in: ["emergency", "broadcast"] },
      responded: true,
      _id: { $ne: new ObjectId(id) },
    });
    if (existingCommitment) {
      return res.status(400).json({
        message:
          "You have already committed to another emergency request. Please complete that first.",
      });
    }

    await notificationCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { responded: true, read: true } },
    );

    // Emit updated slot stats for this broadcast so all clients refresh
    if (notif.broadcastId) {
      const respondedCount = await notificationCollection.countDocuments({
        broadcastId: notif.broadcastId,
        responded: true,
      });
      const units = notif.unitsNeeded || 0;
      io.emit("broadcastUpdated", {
        broadcastId: notif.broadcastId,
        respondedCount,
        unitsNeeded: units,
        slotsLeft: Math.max(0, units - respondedCount),
        isFull: units > 0 && respondedCount >= units,
      });
    }

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get broadcast slot stats
app.get("/broadcast/stats/:broadcastId", async (req, res) => {
  try {
    const { broadcastId } = req.params;
    // Find one notification for this broadcast to get unitsNeeded
    const sample = await notificationCollection.findOne({ broadcastId });
    if (!sample)
      return res.status(404).json({ message: "Broadcast not found" });
    const respondedCount = await notificationCollection.countDocuments({
      broadcastId,
      responded: true,
    });
    const units = sample.unitsNeeded || 0;
    res.json({
      broadcastId,
      respondedCount,
      unitsNeeded: units,
      slotsLeft: Math.max(0, units - respondedCount),
      isFull: units > 0 && respondedCount >= units,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get notifications for user
app.get("/notifications/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const notifications = await notificationCollection
      .find({ userId: email })
      .sort({ createdAt: -1 })
      .limit(50)
      .toArray();

    // Filter out notifications for cancelled requests
    const validNotifications = [];
    for (const notif of notifications) {
      if (notif.requestId) {
        const request = await requestCollection.findOne({
          _id: notif.requestId,
        });
        if (request && request.status !== "cancelled") {
          validNotifications.push(notif);
        } else if (!request || request.status === "cancelled") {
          // Delete invalid notification
          await notificationCollection.deleteOne({ _id: notif._id });
        }
      } else {
        validNotifications.push(notif);
      }
    }

    res.json(validNotifications);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete single notification
app.delete("/notifications/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const notification = await notificationCollection.findOne({
      _id: new ObjectId(id),
    });

    if (notification && !notification.read) {
      // Mark as read with timestamp
      const readAt = new Date();
      await notificationCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { read: true, readAt: readAt } },
      );

      // Schedule deletion after 5 minutes
      setTimeout(async () => {
        try {
          await notificationCollection.deleteOne({ _id: new ObjectId(id) });
          console.log(`Auto-deleted notification ${id} after 5 minutes`);
          io.emit("notificationDeleted", { notificationId: id });
        } catch (err) {
          console.error("Error auto-deleting notification:", err);
        }
      }, 300000);

      res.json({
        success: true,
        message: "Notification marked as read, will be deleted in 5 minutes",
      });
    } else {
      // If already read or doesn't exist, just delete immediately
      await notificationCollection.deleteOne({ _id: new ObjectId(id) });
      res.json({ success: true });
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete all notifications for a user
app.delete("/notifications/:email/all", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    await notificationCollection.deleteMany({ userId: email });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mark notification as read (keeping for backward compatibility)
app.put("/notifications/:id/read", async (req, res) => {
  try {
    const { id } = req.params;
    const timestamp = new Date();
    await notificationCollection.updateOne(
      { _id: new ObjectId(id) },
      { $set: { read: true, readAt: timestamp } },
    );

    // Schedule deletion after 5 minutes (300000 milliseconds)
    setTimeout(async () => {
      try {
        await notificationCollection.deleteOne({ _id: new ObjectId(id) });
        console.log(`Auto-deleted notification ${id} after 5 minutes`);
      } catch (err) {
        console.error("Error auto-deleting notification:", err);
      }
    }, 300000);

    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mark all notifications as read (keeping for backward compatibility)
app.put("/notifications/:email/read-all", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const timestamp = new Date();
    const result = await notificationCollection.updateMany(
      { userId: email, read: { $ne: true } },
      { $set: { read: true, readAt: timestamp } },
    );

    // Get all notification IDs that were just marked as read
    const notifications = await notificationCollection
      .find({
        userId: email,
        read: true,
        readAt: { $gte: timestamp },
      })
      .toArray();

    // Schedule deletion for each notification after 5 minutes
    notifications.forEach((notif) => {
      setTimeout(async () => {
        try {
          await notificationCollection.deleteOne({ _id: notif._id });
          console.log(`Auto-deleted notification ${notif._id} after 5 minutes`);
          io.emit("notificationDeleted", {
            notificationId: notif._id.toString(),
          });
        } catch (err) {
          console.error("Error auto-deleting notification:", err);
        }
      }, 300000);
    });

    res.json({ success: true, count: result.modifiedCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- SOCKET.IO REAL-TIME CHAT --------------------
const userSockets = new Map(); // email -> socketId

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  // User joins with their email
  socket.on("join", (email) => {
    userSockets.set(email.toLowerCase(), socket.id);
    console.log(`${email} joined with socket ${socket.id}`);
  });

  // Join a specific request room for chat
  socket.on("joinRequest", (requestId) => {
    socket.join(requestId);
    console.log(`Socket ${socket.id} joined request ${requestId}`);
  });

  // Send chat message
  socket.on("sendMessage", async (data) => {
    try {
      const { requestId, fromEmail, message, location } = data;

      const chatMessage = {
        requestId,
        fromEmail: fromEmail.toLowerCase(),
        message,
        location: location || null,
        createdAt: new Date(),
      };

      await chatCollection.insertOne(chatMessage);

      // Emit to everyone in the request room
      io.to(requestId).emit("newMessage", chatMessage);
    } catch (err) {
      console.error("Error sending message:", err);
    }
  });

  // Share location
  socket.on("shareLocation", async (data) => {
    const { requestId, fromEmail, location } = data;
    console.log(
      `Location shared by ${fromEmail} in request ${requestId}:`,
      location,
    );
    io.to(requestId).emit("locationUpdate", { fromEmail, location });
    console.log(`Location update broadcasted to room ${requestId}`);
  });

  socket.on("disconnect", () => {
    // Remove user from map
    for (const [email, socketId] of userSockets.entries()) {
      if (socketId === socket.id) {
        userSockets.delete(email);
        break;
      }
    }
    console.log("User disconnected:", socket.id);
  });
});

// -------------------- INVENTORY MANAGEMENT --------------------

// Get blood inventory
app.get("/inventory", async (req, res) => {
  try {
    const inventory = await inventoryCollection.findOne({
      type: "blood_stock",
    });
    res.json(inventory);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update blood inventory (staff only)
app.put("/inventory/update", async (req, res) => {
  try {
    const { bloodType, units, threshold, updatedBy } = req.body;
    console.log("\n=== INVENTORY UPDATE ===");
    console.log("Request body:", { bloodType, units, threshold, updatedBy });

    // Verify user is medical staff
    const user = await userCollection.findOne({
      email: { $regex: `^${updatedBy}$`, $options: "i" },
    });
    console.log("User found:", user ? "YES" : "NO", user?.role);
    if (!user || user.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can update inventory" });
    }

    const setField = {};
    const incField = {};

    const parsedUnits =
      units !== undefined && units !== "" && units !== null
        ? parseInt(units)
        : null;
    const parsedThreshold =
      threshold !== undefined && threshold !== "" && threshold !== null
        ? parseInt(threshold)
        : null;

    if (parsedUnits !== null && !isNaN(parsedUnits)) {
      incField[`stocks.${bloodType}.units`] = parsedUnits;
      console.log("Incrementing units by:", parsedUnits);
    }
    if (parsedThreshold !== null && !isNaN(parsedThreshold)) {
      setField[`stocks.${bloodType}.threshold`] = parsedThreshold;
      console.log("Setting threshold:", parsedThreshold);
    }
    setField.updatedAt = new Date();
    setField.updatedBy = updatedBy;
    console.log("Inc field:", incField);
    console.log("Set field:", setField);

    // Check if inventory exists first
    const existingInventory = await inventoryCollection.findOne({
      type: "blood_stock",
    });
    console.log("Existing inventory:", existingInventory ? "YES" : "NO");
    if (!existingInventory) {
      console.log("Creating new inventory document...");
      await inventoryCollection.insertOne({
        type: "blood_stock",
        stocks: {
          "A+": { units: 0, threshold: 10 },
          "A-": { units: 0, threshold: 5 },
          "B+": { units: 0, threshold: 10 },
          "B-": { units: 0, threshold: 5 },
          "AB+": { units: 0, threshold: 5 },
          "AB-": { units: 0, threshold: 3 },
          "O+": { units: 0, threshold: 15 },
          "O-": { units: 0, threshold: 10 },
        },
        updatedAt: new Date(),
      });
    }

    const updateOp = { $set: setField };
    if (Object.keys(incField).length > 0) {
      updateOp.$inc = incField;
    }

    const result = await inventoryCollection.findOneAndUpdate(
      { type: "blood_stock" },
      updateOp,
      { returnDocument: "after" },
    );
    console.log("Update result:", result);

    // Handle both old (.value) and new MongoDB driver return formats
    const inventory = result?.value || result;
    console.log("Final inventory:", inventory ? "YES" : "NO");
    if (!inventory) {
      return res.status(404).json({ message: "Inventory not found" });
    }

    // Check if below threshold and emit alert
    const stock = inventory.stocks[bloodType];
    if (stock && stock.units < stock.threshold) {
      io.emit("lowStockAlert", {
        bloodType,
        units: stock.units,
        threshold: stock.threshold,
      });
    }

    io.emit("inventoryUpdated", inventory);
    res.json(inventory);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Bulk update inventory
app.put("/inventory/bulk-update", async (req, res) => {
  try {
    const { stocks, updatedBy } = req.body;

    const user = await userCollection.findOne({
      email: { $regex: `^${updatedBy}$`, $options: "i" },
    });
    if (!user || user.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can update inventory" });
    }

    const result = await inventoryCollection.findOneAndUpdate(
      { type: "blood_stock" },
      { $set: { stocks, updatedAt: new Date(), updatedBy } },
      { returnDocument: "after" },
    );

    // Handle both old (.value) and new MongoDB driver return formats
    const inventory = result?.value || result;
    if (!inventory) {
      return res.status(404).json({ message: "Inventory not found" });
    }

    // Check all thresholds
    const alerts = [];
    for (const [type, data] of Object.entries(inventory.stocks)) {
      if (data.units < data.threshold) {
        alerts.push({
          bloodType: type,
          units: data.units,
          threshold: data.threshold,
        });
      }
    }
    if (alerts.length > 0) {
      io.emit("lowStockAlerts", alerts);
    }

    io.emit("inventoryUpdated", inventory);
    res.json(inventory);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mass broadcast to donors
app.post("/inventory/broadcast", async (req, res) => {
  try {
    const { bloodType, message, senderEmail, unitsNeeded } = req.body;

    const sender = await userCollection.findOne({
      email: { $regex: `^${senderEmail}$`, $options: "i" },
    });
    if (!sender || sender.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can send broadcasts" });
    }

    // Find all users with matching blood type (excluding medical staff and guest donors)
    const donors = await userCollection
      .find({
        bloodType: bloodType,
        role: { $in: ["user"] },
      })
      .toArray();

    // Shared broadcastId so all notifications for this broadcast share the same ID
    const broadcastId = new ObjectId().toString();
    const units = parseInt(unitsNeeded) || 0;

    const notifications = [];
    for (const donor of donors) {
      const notification = {
        userId: donor.email.toLowerCase(),
        type: "broadcast",
        broadcastId,
        unitsNeeded: units,
        fromEmail: senderEmail,
        fromName: sender.medicalName || sender.name || "Medical Staff",
        message:
          message ||
          `Urgent need for ${bloodType} blood. Please consider donating!`,
        bloodType: bloodType,
        read: false,
        createdAt: new Date(),
      };
      notifications.push(notification);
      io.emit("notification", { userId: donor.email, notification });
    }

    if (notifications.length > 0) {
      await notificationCollection.insertMany(notifications);
    }

    // Emit initial stats so staff dashboard can display 0/N immediately
    io.emit("broadcastUpdated", {
      broadcastId,
      respondedCount: 0,
      unitsNeeded: units,
      slotsLeft: units,
      isFull: false,
    });

    res.json({
      success: true,
      notified: donors.length,
      broadcastId,
      unitsNeeded: units,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- APPOINTMENT MANAGEMENT --------------------

// Create appointment slot (staff only)
app.post("/appointments/slot", async (req, res) => {
  try {
    const { date, startTime, endTime, capacity, createdBy } = req.body;

    const user = await userCollection.findOne({
      email: createdBy?.toLowerCase(),
    });
    if (!user || user.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can create slots" });
    }

    const slot = {
      date,
      startTime,
      endTime,
      capacity: parseInt(capacity) || 1,
      bookedCount: 0,
      bookings: [],
      createdBy: createdBy.toLowerCase(),
      medicalName: user.medicalName || null,
      createdAt: new Date(),
      status: "active",
    };

    const result = await appointmentCollection.insertOne(slot);
    io.emit("appointmentSlotCreated", { ...slot, _id: result.insertedId });
    res.status(201).json({ ...slot, _id: result.insertedId });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all appointment slots
app.get("/appointments/slots", async (req, res) => {
  try {
    const { date, medicalEmail } = req.query;
    const query = { status: "active" };
    if (date) query.date = date;
    if (medicalEmail) query.createdBy = medicalEmail.toLowerCase();

    const slots = await appointmentCollection
      .find(query)
      .sort({ date: 1, startTime: 1 })
      .toArray();
    res.json(slots);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Book appointment (donor)
app.post("/appointments/book", async (req, res) => {
  try {
    const { slotId, donorEmail, donorName, bloodType } = req.body;

    const slot = await appointmentCollection.findOne({
      _id: new ObjectId(slotId),
    });
    if (!slot) {
      return res.status(404).json({ message: "Slot not found" });
    }

    if (slot.bookedCount >= slot.capacity) {
      return res.status(400).json({ message: "Slot is fully booked" });
    }

    // Check if donor already booked this slot
    const alreadyBooked = slot.bookings.find(
      (b) => b.donorEmail === donorEmail.toLowerCase(),
    );
    if (alreadyBooked) {
      return res
        .status(400)
        .json({ message: "You have already booked this slot" });
    }

    const booking = {
      donorEmail: donorEmail.toLowerCase(),
      donorName,
      bloodType,
      status: "booked", // booked, arrived, completed, cancelled
      bookedAt: new Date(),
      arrivedAt: null,
      completedAt: null,
      adverseReaction: null,
      notes: null,
    };

    const result = await appointmentCollection.findOneAndUpdate(
      { _id: new ObjectId(slotId) },
      {
        $push: { bookings: booking },
        $inc: { bookedCount: 1 },
      },
      { returnDocument: "after" },
    );

    const updatedSlot = result?.value || result;

    // Notify staff
    const notification = {
      userId: slot.createdBy,
      type: "appointment_booked",
      fromEmail: donorEmail.toLowerCase(),
      fromName: donorName,
      message: `${donorName} booked an appointment for ${slot.date} at ${slot.startTime}`,
      slotId: slotId,
      read: false,
      createdAt: new Date(),
    };
    await notificationCollection.insertOne(notification);
    io.emit("notification", { userId: slot.createdBy, notification });
    io.emit("appointmentBooked", { slotId, booking });

    res.json(updatedSlot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Cancel appointment booking (donor)
app.put("/appointments/cancel/:slotId", async (req, res) => {
  try {
    const { slotId } = req.params;
    const { donorEmail } = req.body;

    const result = await appointmentCollection.findOneAndUpdate(
      {
        _id: new ObjectId(slotId),
        "bookings.donorEmail": donorEmail.toLowerCase(),
      },
      {
        $set: { "bookings.$.status": "cancelled" },
        $inc: { bookedCount: -1 },
      },
      { returnDocument: "after" },
    );

    const updatedSlot = result?.value || result;
    if (!updatedSlot) {
      return res.status(404).json({ message: "Booking not found" });
    }

    io.emit("appointmentCancelled", { slotId, donorEmail });
    res.json(updatedSlot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get donor's appointments
app.get("/appointments/donor/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const appointments = await appointmentCollection
      .find({
        "bookings.donorEmail": email,
        "bookings.status": { $ne: "cancelled" },
      })
      .sort({ date: 1 })
      .toArray();

    res.json(appointments);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- CHECK-IN SYSTEM --------------------

// Mark donor as arrived (staff only)
app.put("/appointments/checkin/:slotId", async (req, res) => {
  try {
    const { slotId } = req.params;
    const { donorEmail, staffEmail } = req.body;

    const staff = await userCollection.findOne({
      email: staffEmail?.toLowerCase(),
    });
    if (!staff || staff.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can check in donors" });
    }

    const result = await appointmentCollection.findOneAndUpdate(
      {
        _id: new ObjectId(slotId),
        "bookings.donorEmail": donorEmail.toLowerCase(),
      },
      {
        $set: {
          "bookings.$.status": "arrived",
          "bookings.$.arrivedAt": new Date(),
          "bookings.$.checkedInBy": staffEmail.toLowerCase(),
        },
      },
      { returnDocument: "after" },
    );

    const updatedSlot = result?.value || result;
    if (!updatedSlot) {
      return res.status(404).json({ message: "Booking not found" });
    }

    // Check-in means the donor has physically shown up and donated.
    // Set lastDonated now so the 90-day cooldown starts immediately.
    const today = new Date().toISOString().split("T")[0];
    const donor = await userCollection.findOne({
      email: donorEmail.toLowerCase(),
    });

    const updateData = { lastDonated: today };
    // If first successful donation, mark as verified
    if (donor && !donor.verified) {
      updateData.verified = true;
      updateData.verifiedAt = new Date();
      updateData.verifiedBy = staffEmail.toLowerCase();
    }
    await userCollection.updateOne(
      { email: donorEmail.toLowerCase() },
      { $set: updateData },
    );

    // Notify the donor's AppointmentBooking page so the cooldown banner appears
    io.emit("donationCompleted", {
      slotId,
      donorEmail,
      lastDonated: today,
      verified: donor ? !donor.verified : false,
    });

    io.emit("donorArrived", { slotId, donorEmail });
    res.json(updatedSlot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Mark donation as completed (staff only)
app.put("/appointments/complete/:slotId", async (req, res) => {
  try {
    const { slotId } = req.params;
    const { donorEmail, staffEmail, adverseReaction, notes, unitsCollected } =
      req.body;

    const staff = await userCollection.findOne({
      email: staffEmail?.toLowerCase(),
    });
    if (!staff || staff.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can complete donations" });
    }

    const slot = await appointmentCollection.findOne({
      _id: new ObjectId(slotId),
    });
    const booking = slot?.bookings.find(
      (b) => b.donorEmail === donorEmail.toLowerCase(),
    );

    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    const today = new Date().toISOString().split("T")[0];

    // Update appointment
    const result = await appointmentCollection.findOneAndUpdate(
      {
        _id: new ObjectId(slotId),
        "bookings.donorEmail": donorEmail.toLowerCase(),
      },
      {
        $set: {
          "bookings.$.status": "completed",
          "bookings.$.completedAt": new Date(),
          "bookings.$.completedBy": staffEmail.toLowerCase(),
          "bookings.$.adverseReaction": adverseReaction || null,
          "bookings.$.notes": notes || null,
          "bookings.$.unitsCollected": unitsCollected || 1,
        },
      },
      { returnDocument: "after" },
    );

    const updatedSlot = result?.value || result;

    // Update donor's lastDonated and verified status
    const donor = await userCollection.findOne({
      email: donorEmail.toLowerCase(),
    });
    // lastDonated was already set at check-in; only update verified here if not already done
    const updateData = {};
    if (donor && !donor.verified) {
      updateData.verified = true;
      updateData.verifiedAt = new Date();
      updateData.verifiedBy = staffEmail.toLowerCase();
    }
    if (Object.keys(updateData).length > 0) {
      await userCollection.updateOne(
        { email: donorEmail.toLowerCase() },
        { $set: updateData },
      );
    }

    // Create donor record for history
    const donorRecord = {
      donorEmail: donorEmail.toLowerCase(),
      donorName: booking.donorName,
      bloodType: booking.bloodType,
      slotId: slotId,
      date: slot.date,
      completedAt: new Date(),
      completedBy: staffEmail.toLowerCase(),
      medicalName: staff.medicalName || null,
      adverseReaction: adverseReaction || null,
      notes: notes || null,
      unitsCollected: unitsCollected || 1,
    };
    await donorRecordCollection.insertOne(donorRecord);

    // Update inventory if blood type is known
    if (booking.bloodType && unitsCollected) {
      await inventoryCollection.findOneAndUpdate(
        { type: "blood_stock" },
        {
          $inc: {
            [`stocks.${booking.bloodType}.units`]:
              parseInt(unitsCollected) || 1,
          },
          $set: { updatedAt: new Date(), updatedBy: staffEmail },
        },
      );
      const inventory = await inventoryCollection.findOne({
        type: "blood_stock",
      });
      io.emit("inventoryUpdated", inventory);
    }

    io.emit("donationCompleted", {
      slotId,
      donorEmail,
      lastDonated: today,
      verified: donor ? !donor.verified : false,
    });
    res.json(updatedSlot);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- DONOR RECORDS & VERIFICATION --------------------

// Get donor records (history)
app.get("/donor-records/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const records = await donorRecordCollection
      .find({ donorEmail: email })
      .sort({ completedAt: -1 })
      .toArray();
    res.json(records);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all donor records (staff only)
app.get("/donor-records", async (req, res) => {
  try {
    const { staffEmail } = req.query;

    if (staffEmail) {
      const staff = await userCollection.findOne({
        email: staffEmail.toLowerCase(),
      });
      if (!staff || staff.role !== "medical") {
        return res
          .status(403)
          .json({ message: "Only medical staff can view all records" });
      }
    }

    const records = await donorRecordCollection
      .find({})
      .sort({ completedAt: -1 })
      .limit(100)
      .toArray();
    res.json(records);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Manually verify a donor (staff only)
app.put("/user/verify/:email", async (req, res) => {
  try {
    const donorEmail = req.params.email.toLowerCase();
    const { staffEmail } = req.body;

    const staff = await userCollection.findOne({
      email: staffEmail?.toLowerCase(),
    });
    if (!staff || staff.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can verify donors" });
    }

    const result = await userCollection.findOneAndUpdate(
      { email: donorEmail },
      {
        $set: {
          verified: true,
          verifiedAt: new Date(),
          verifiedBy: staffEmail.toLowerCase(),
        },
      },
      { returnDocument: "after" },
    );

    const updatedUser = result?.value || result;
    if (!updatedUser) {
      return res.status(404).json({ message: "User not found" });
    }

    // Notify donor
    const notification = {
      userId: donorEmail,
      type: "verified",
      fromEmail: staffEmail,
      fromName: staff.medicalName || staff.name || "Medical Staff",
      message: "Congratulations! Your donor profile has been verified.",
      read: false,
      createdAt: new Date(),
    };
    await notificationCollection.insertOne(notification);
    io.emit("notification", { userId: donorEmail, notification });
    io.emit("donorVerified", { email: donorEmail });

    res.json(updatedUser);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// -------------------- EMERGENCY MODE --------------------

// Get emergency mode status
app.get("/emergency-mode", async (req, res) => {
  try {
    const emergency = await emergencyModeCollection.findOne({});
    res.json(emergency);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Toggle emergency mode (staff only)
app.put("/emergency-mode/toggle", async (req, res) => {
  try {
    const {
      active,
      message,
      targetBloodTypes,
      staffEmail,
      appointmentDate,
      appointmentTime,
      unitsNeeded,
    } = req.body;

    const staff = await userCollection.findOne({
      email: staffEmail?.toLowerCase(),
    });
    if (!staff || staff.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can toggle emergency mode" });
    }

    // Create emergency request document when activating
    let emergencyRequestId = null;
    if (active) {
      const emergencyRequest = {
        staffEmail: staffEmail.toLowerCase(),
        staffName: staff.medicalName || staff.name || "Medical Staff",
        medicalName: staff.medicalName || null,
        staffMobile: staff.mobile || null,
        staffAddress: staff.address || null,
        message: message || "EMERGENCY: Blood donation urgently needed!",
        targetBloodTypes: targetBloodTypes || [],
        appointmentDate: appointmentDate || null,
        appointmentTime: appointmentTime || null,
        unitsNeeded: parseInt(unitsNeeded) || 1,
        status: "active", // active, fulfilled, cancelled
        acceptedDonors: [],
        createdAt: new Date(),
      };
      const insertResult =
        await emergencyRequestCollection.insertOne(emergencyRequest);
      emergencyRequestId = insertResult.insertedId;
    }

    const updateData = {
      active: active,
      message: message || "Emergency! Blood donation urgently needed.",
      targetBloodTypes: targetBloodTypes || [],
      appointmentDate: active ? appointmentDate : null,
      appointmentTime: active ? appointmentTime : null,
      unitsNeeded: active ? parseInt(unitsNeeded) || 1 : null,
      currentRequestId: active ? emergencyRequestId : null,
      activatedBy: active ? staffEmail.toLowerCase() : null,
      activatedByName: active ? staff.medicalName || staff.name : null,
      activatedAt: active ? new Date() : null,
      updatedAt: new Date(),
    };

    const result = await emergencyModeCollection.findOneAndUpdate(
      {},
      { $set: updateData },
      { returnDocument: "after" },
    );

    const updatedEmergency = result?.value || result;

    // If activating emergency mode, notify all relevant donors
    if (active) {
      const query = { role: "user" };
      if (targetBloodTypes && targetBloodTypes.length > 0) {
        query.bloodType = { $in: targetBloodTypes };
      }

      const donors = await userCollection.find(query).toArray();
      const notifications = [];

      for (const donor of donors) {
        const notification = {
          userId: donor.email.toLowerCase(),
          type: "emergency",
          emergencyRequestId: emergencyRequestId.toString(),
          fromEmail: staffEmail,
          fromName: staff.medicalName || staff.name || "Medical Staff",
          message:
            message ||
            "EMERGENCY: Blood donation urgently needed in your area!",
          appointmentDate: appointmentDate || null,
          appointmentTime: appointmentTime || null,
          targetBloodTypes: targetBloodTypes || [],
          priority: "high",
          read: false,
          createdAt: new Date(),
        };
        notifications.push(notification);
        io.emit("emergencyAlert", { userId: donor.email, notification });
      }

      if (notifications.length > 0) {
        await notificationCollection.insertMany(notifications);
      }

      io.emit("emergencyModeChanged", {
        active: true,
        notified: donors.length,
        emergencyRequestId: emergencyRequestId.toString(),
      });
      res.json({
        ...updatedEmergency,
        notified: donors.length,
        emergencyRequestId,
      });
    } else {
      // When deactivating, mark the current request as cancelled
      if (updatedEmergency?.currentRequestId) {
        await emergencyRequestCollection.updateOne(
          { _id: updatedEmergency.currentRequestId },
          { $set: { status: "cancelled", cancelledAt: new Date() } },
        );
      }
      io.emit("emergencyModeChanged", { active: false });
      res.json(updatedEmergency);
    }
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get emergency request details
app.get("/emergency-request/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const request = await emergencyRequestCollection.findOne({
      _id: new ObjectId(id),
    });
    if (!request) {
      return res.status(404).json({ message: "Emergency request not found" });
    }
    res.json(request);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all emergency requests for staff
app.get("/emergency-requests/staff/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const requests = await emergencyRequestCollection
      .find({ staffEmail: email })
      .sort({ createdAt: -1 })
      .limit(20)
      .toArray();

    // Enrich acceptedDonors with current mobile from user collection
    for (const request of requests) {
      if (request.acceptedDonors && request.acceptedDonors.length > 0) {
        for (const donor of request.acceptedDonors) {
          if (!donor.donorMobile) {
            const donorUser = await userCollection.findOne({
              email: { $regex: `^${donor.donorEmail}$`, $options: "i" },
            });
            if (donorUser && donorUser.mobile) {
              donor.donorMobile = donorUser.mobile;
            }
          }
        }
      }
    }

    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Accept emergency request (donor)
app.post("/emergency-request/:id/accept", async (req, res) => {
  try {
    const { id } = req.params;
    const { donorEmail, donorName, bloodType, donorMobile, notificationId } =
      req.body;

    const emergencyRequest = await emergencyRequestCollection.findOne({
      _id: new ObjectId(id),
    });
    if (!emergencyRequest) {
      return res.status(404).json({ message: "Emergency request not found" });
    }

    if (emergencyRequest.status !== "active") {
      return res
        .status(400)
        .json({ message: "This emergency request is no longer active" });
    }

    // Check if donor already accepted this same request
    const alreadyAccepted = emergencyRequest.acceptedDonors?.find(
      (d) => d.donorEmail === donorEmail.toLowerCase(),
    );
    if (alreadyAccepted) {
      return res
        .status(400)
        .json({ message: "You have already accepted this request" });
    }

    // Check if donor is already committed to a DIFFERENT active emergency
    const existingCommitment = await notificationCollection.findOne({
      userId: {
        $regex: `^${donorEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
        $options: "i",
      },
      type: { $in: ["emergency", "broadcast"] },
      responded: true,
      ...(notificationId
        ? { _id: { $ne: new ObjectId(notificationId) } }
        : { emergencyRequestId: { $ne: id } }),
    });
    if (existingCommitment) {
      return res.status(400).json({
        message:
          "You have already committed to another emergency request. Please complete that first.",
      });
    }

    // Create or find appointment slot for the emergency
    let slot = await appointmentCollection.findOne({
      emergencyRequestId: id,
      createdBy: emergencyRequest.staffEmail,
    });

    if (!slot) {
      // Create a new slot for this emergency
      const newSlot = {
        date: emergencyRequest.appointmentDate,
        startTime: emergencyRequest.appointmentTime,
        endTime: emergencyRequest.appointmentTime, // Same as start for emergency
        capacity: emergencyRequest.unitsNeeded || 10,
        bookedCount: 0,
        bookings: [],
        createdBy: emergencyRequest.staffEmail,
        medicalName: emergencyRequest.medicalName,
        emergencyRequestId: id,
        isEmergency: true,
        createdAt: new Date(),
        status: "active",
      };
      const slotResult = await appointmentCollection.insertOne(newSlot);
      slot = { ...newSlot, _id: slotResult.insertedId };
    }

    // Add booking to the slot
    const booking = {
      donorEmail: donorEmail.toLowerCase(),
      donorName,
      bloodType,
      status: "booked",
      isEmergencyResponse: true,
      bookedAt: new Date(),
      arrivedAt: null,
      completedAt: null,
    };

    await appointmentCollection.findOneAndUpdate(
      { _id: slot._id },
      {
        $push: { bookings: booking },
        $inc: { bookedCount: 1 },
      },
    );

    // Add donor to acceptedDonors in emergency request
    await emergencyRequestCollection.updateOne(
      { _id: new ObjectId(id) },
      {
        $push: {
          acceptedDonors: {
            donorEmail: donorEmail.toLowerCase(),
            donorName,
            bloodType,
            donorMobile: donorMobile || null,
            acceptedAt: new Date(),
            slotId: slot._id.toString(),
          },
        },
      },
    );

    // Mark the donor's emergency notification as responded so the UI shows the green badge
    // Use notificationId for an exact match if provided (avoids email-case mismatches)
    const notifFilter = notificationId
      ? { _id: new ObjectId(notificationId) }
      : {
          userId: {
            $regex: `^${donorEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
            $options: "i",
          },
          emergencyRequestId: id,
          type: { $in: ["emergency", "broadcast"] },
        };
    await notificationCollection.updateOne(notifFilter, {
      $set: { responded: true },
    });

    // Notify staff that a donor accepted
    const notification = {
      userId: emergencyRequest.staffEmail,
      type: "emergency_accepted",
      fromEmail: donorEmail.toLowerCase(),
      fromName: donorName,
      emergencyRequestId: id,
      message: `${donorName} (${bloodType}) accepted your emergency blood request for ${emergencyRequest.appointmentDate} at ${emergencyRequest.appointmentTime}`,
      read: false,
      createdAt: new Date(),
    };
    await notificationCollection.insertOne(notification);
    io.emit("notification", {
      userId: emergencyRequest.staffEmail,
      notification,
    });

    // Check if all units are fulfilled
    const updatedRequest = await emergencyRequestCollection.findOne({
      _id: new ObjectId(id),
    });
    const acceptedCount = updatedRequest.acceptedDonors?.length || 0;
    const unitsNeeded = updatedRequest.unitsNeeded || 1;

    let isFulfilled = false;
    if (acceptedCount >= unitsNeeded) {
      // Mark emergency request as fulfilled
      isFulfilled = true;
      await emergencyRequestCollection.updateOne(
        { _id: new ObjectId(id) },
        { $set: { status: "fulfilled", fulfilledAt: new Date() } },
      );

      // Remove emergency notifications from donors who didn't accept
      const acceptedEmails = updatedRequest.acceptedDonors.map(
        (d) => d.donorEmail,
      );
      await notificationCollection.deleteMany({
        emergencyRequestId: id,
        type: "emergency",
        userId: { $nin: acceptedEmails },
      });

      // Notify all non-accepted donors that the emergency is over
      io.emit("emergencyFulfilled", { emergencyRequestId: id });

      // Check if this was the current active emergency and deactivate if no other active requests
      const activeRequests = await emergencyRequestCollection.countDocuments({
        staffEmail: emergencyRequest.staffEmail,
        status: "active",
      });

      if (activeRequests === 0) {
        await emergencyModeCollection.updateOne(
          {},
          {
            $set: {
              active: false,
              currentRequestId: null,
              updatedAt: new Date(),
            },
          },
        );
        io.emit("emergencyModeChanged", { active: false });
      }
    }

    io.emit("emergencyAccepted", {
      emergencyRequestId: id,
      donorEmail: donorEmail.toLowerCase(),
      donorName,
      bloodType,
      slotId: slot._id.toString(),
      isFulfilled,
      acceptedCount,
      unitsNeeded,
    });

    res.json({
      success: true,
      message:
        "Emergency request accepted! Your appointment has been scheduled.",
      appointment: {
        date: emergencyRequest.appointmentDate,
        time: emergencyRequest.appointmentTime,
        location: emergencyRequest.medicalName,
        slotId: slot._id.toString(),
      },
      isFulfilled,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get donor's emergency responses
app.get("/emergency-requests/donor/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const requests = await emergencyRequestCollection
      .find({ "acceptedDonors.donorEmail": email })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Delete appointment slot (staff only)
app.delete("/appointments/slot/:slotId", async (req, res) => {
  try {
    const { slotId } = req.params;
    const { staffEmail } = req.body;

    const staff = await userCollection.findOne({
      email: staffEmail?.toLowerCase(),
    });
    if (!staff || staff.role !== "medical") {
      return res
        .status(403)
        .json({ message: "Only medical staff can delete slots" });
    }

    await appointmentCollection.deleteOne({ _id: new ObjectId(slotId) });
    io.emit("appointmentSlotDeleted", { slotId });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* -------------------- ADMIN ROUTES -------------------- */

// Get all staff verification requests
app.get("/admin/staff-requests", async (req, res) => {
  try {
    const requests = await staffVerificationCollection
      .find()
      .sort({ submittedAt: -1 })
      .toArray();
    res.json(requests);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Approve a staff request
app.put("/admin/staff-requests/:id/approve", async (req, res) => {
  try {
    const { id } = req.params;
    const { reviewedBy, note } = req.body;

    const verif = await staffVerificationCollection.findOne({
      _id: new ObjectId(id),
    });
    if (!verif) return res.status(404).json({ message: "Request not found" });

    await staffVerificationCollection.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          status: "approved",
          reviewedAt: new Date(),
          reviewedBy: reviewedBy || "admin",
          reviewNote: note || null,
        },
      },
    );

    // Update user record
    await userCollection.updateOne(
      { email: verif.email },
      { $set: { verified: true, verificationStatus: "approved" } },
    );

    // Log activity
    await activityLogCollection.insertOne({
      type: "staff_approved",
      email: verif.email,
      name: verif.name,
      medicalName: verif.medicalName,
      description: `Medical staff ${verif.name || verif.email} approved by admin`,
      createdAt: new Date(),
    });

    res.json({ message: "Staff request approved" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Reject a staff request
app.put("/admin/staff-requests/:id/reject", async (req, res) => {
  try {
    const { id } = req.params;
    const { reviewedBy, note } = req.body;

    const verif = await staffVerificationCollection.findOne({
      _id: new ObjectId(id),
    });
    if (!verif) return res.status(404).json({ message: "Request not found" });

    await staffVerificationCollection.updateOne(
      { _id: new ObjectId(id) },
      {
        $set: {
          status: "rejected",
          reviewedAt: new Date(),
          reviewedBy: reviewedBy || "admin",
          reviewNote: note || null,
        },
      },
    );

    // Update user record
    await userCollection.updateOne(
      { email: verif.email },
      { $set: { verified: false, verificationStatus: "rejected" } },
    );

    // Log activity
    await activityLogCollection.insertOne({
      type: "staff_rejected",
      email: verif.email,
      name: verif.name,
      medicalName: verif.medicalName,
      description: `Medical staff ${verif.name || verif.email} rejected by admin`,
      createdAt: new Date(),
    });

    res.json({ message: "Staff request rejected" });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Verify a donor by admin
app.put("/admin/verify-user/:email", async (req, res) => {
  try {
    const email = req.params.email.toLowerCase();
    const { verified } = req.body;
    await userCollection.updateOne(
      { email },
      { $set: { adminVerified: !!verified } },
    );

    await activityLogCollection.insertOne({
      type: verified ? "user_verified" : "user_unverified",
      email,
      description: `User ${email} ${verified ? "verified" : "unverified"} by admin`,
      createdAt: new Date(),
    });

    res.json({
      message: `User ${verified ? "verified" : "unverified"} successfully`,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Search donor by email or phone
app.get("/admin/search-donor", async (req, res) => {
  try {
    const { q } = req.query;
    if (!q) return res.status(400).json({ message: "Query required" });

    const searchQuery = {
      $or: [
        { email: { $regex: q, $options: "i" } },
        { mobile: { $regex: q, $options: "i" } },
      ],
    };
    const users = await userCollection.find(searchQuery).limit(20).toArray();
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all medical staff (for activity tracking)
app.get("/admin/medical-staff", async (req, res) => {
  try {
    const staff = await userCollection
      .find({ role: "medical" })
      .sort({ createdAt: -1 })
      .toArray();
    res.json(staff);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get activity log
app.get("/admin/activity-log", async (req, res) => {
  try {
    const logs = await activityLogCollection
      .find()
      .sort({ createdAt: -1 })
      .limit(200)
      .toArray();
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get today's dashboard stats
app.get("/admin/daily-stats", async (req, res) => {
  try {
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const [
      // Today's counts
      newUsersToday,
      newRealUsersToday,
      pendingStaff,
      approvedStaffToday,
      rejectedStaffToday,
      completedDonationsToday,
      staffCheckInsToday,
      // All-time user breakdown
      totalUsers,
      totalRealUsers,
      totalRegularUsers,
      totalStaff,
      totalGuestDonors,
      // All-time request stats
      totalRequests,
      pendingRequests,
      acceptedRequests,
      rejectedRequests,
      // All-time staff verification stats
      allTimeApprovedStaff,
      allTimeRejectedStaff,
    ] = await Promise.all([
      // Today
      userCollection.countDocuments({
        createdAt: { $gte: todayStart, $lte: todayEnd },
      }),
      userCollection.countDocuments({
        role: { $in: ["user", "medical"] },
        createdAt: { $gte: todayStart, $lte: todayEnd },
      }),
      staffVerificationCollection.countDocuments({ status: "pending" }),
      staffVerificationCollection.countDocuments({
        status: "approved",
        reviewedAt: { $gte: todayStart, $lte: todayEnd },
      }),
      staffVerificationCollection.countDocuments({
        status: "rejected",
        reviewedAt: { $gte: todayStart, $lte: todayEnd },
      }),
      requestCollection.countDocuments({
        status: "completed",
        completedAt: { $gte: todayStart, $lte: todayEnd },
      }),
      appointmentCollection.countDocuments({
        "slots.checkedIn": true,
        updatedAt: { $gte: todayStart, $lte: todayEnd },
      }),
      // All-time user breakdown
      userCollection.countDocuments(),
      userCollection.countDocuments({ role: { $in: ["user", "medical"] } }),
      userCollection.countDocuments({ role: "user" }),
      userCollection.countDocuments({ role: "medical" }),
      userCollection.countDocuments({ role: "donor" }),
      // All-time requests
      requestCollection.countDocuments(),
      requestCollection.countDocuments({ status: "pending" }),
      requestCollection.countDocuments({ status: "accepted" }),
      requestCollection.countDocuments({ status: "cancelled" }),
      // All-time staff verifications
      staffVerificationCollection.countDocuments({ status: "approved" }),
      staffVerificationCollection.countDocuments({ status: "rejected" }),
    ]);

    res.json({
      // Today
      newUsersToday,
      newRealUsersToday,
      pendingStaff,
      approvedStaffToday,
      rejectedStaffToday,
      completedDonationsToday,
      staffCheckInsToday,
      // All-time user breakdown
      totalUsers,
      totalRealUsers,
      totalRegularUsers,
      totalStaff,
      totalGuestDonors,
      // All-time requests
      totalRequests,
      pendingRequests,
      acceptedRequests,
      rejectedRequests,
      // All-time staff
      allTimeApprovedStaff,
      allTimeRejectedStaff,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get all users (for admin)
app.get("/admin/users", async (req, res) => {
  try {
    const users = await userCollection.find().sort({ createdAt: -1 }).toArray();
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* -------------------- SERVER -------------------- */
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
