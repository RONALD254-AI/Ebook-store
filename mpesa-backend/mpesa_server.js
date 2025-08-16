const express = require("express");
const axios = require("axios");
const cors = require("cors");
const bodyParser = require("body-parser");
const dotenv = require("dotenv");

dotenv.config();
const app = express();
app.use(cors());
app.use(bodyParser.json());

const PORT = process.env.PORT || 3000;
const consumerKey = process.env.MPESA_CONSUMER_KEY;
const consumerSecret = process.env.MPESA_CONSUMER_SECRET;
const shortcode = process.env.MPESA_TILL_NUMBER; // Your Till number
const passkey = process.env.MPESA_PASSKEY; // Lipa Na M-Pesa passkey
const callbackBase = process.env.CALLBACK_BASE || `http://localhost:${PORT}`;

const orders = {}; // Temporary in-memory storage

// Get access token from Safaricom API
async function getAccessToken() {
    const auth = Buffer.from(`${consumerKey}:${consumerSecret}`).toString("base64");
    const url = "https://api.safaricom.co.ke/oauth/v1/generate?grant_type=client_credentials";
    const res = await axios.get(url, { headers: { Authorization: `Basic ${auth}` } });
    return res.data.access_token;
}

// Health check endpoint
app.get("/health", (req, res) => res.json({ ok: true }));

// Payment request endpoint
app.post("/pay", async (req, res) => {
    try {
        const { phone: rawPhone, amount } = req.body;
        if (!rawPhone || !amount) {
            return res.status(400).json({ success: false, message: "phone and amount required" });
        }

        let phone = rawPhone.trim();
        if (phone.startsWith("0")) phone = "254" + phone.substring(1);
        if (phone.startsWith("7")) phone = "254" + phone;

        const token = await getAccessToken();
        const timestamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
        const password = Buffer.from(shortcode + passkey + timestamp).toString("base64");

        const body = {
            BusinessShortCode: shortcode,
            Password: password,
            Timestamp: timestamp,
            TransactionType: "CustomerBuyGoodsOnline",
            Amount: Math.round(amount),
            PartyA: phone,
            PartyB: shortcode,
            PhoneNumber: phone,
            CallBackURL: `${callbackBase}/callback`,
            AccountReference: "EbookStore",
            TransactionDesc: "Ebook purchase"
        };

        const mpesaRes = await axios.post(
            "https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest",
            body,
            { headers: { Authorization: `Bearer ${token}` } }
        );

        const data = mpesaRes.data;
        const checkoutRequestId = data?.CheckoutRequestID || null;
        orders[checkoutRequestId] = { status: "pending", phone, amount, createdAt: Date.now() };

        console.log("STK push response:", data);
        res.json({ success: true, message: "STK push sent", checkoutRequestId, raw: data });
    } catch (err) {
        console.error("PAY ERROR:", err.response?.data || err.message);
        res.status(500).json({ success: false, message: "Payment request failed", error: err.response?.data || err.message });
    }
});

// M-Pesa callback endpoint
app.post("/callback", (req, res) => {
    console.log("M-Pesa callback received:", JSON.stringify(req.body).slice(0, 4000));
    try {
        const cb = req.body?.Body?.stkCallback;
        if (!cb) {
            return res.json({ ResultCode: 0, ResultDesc: "Accepted" });
        }

        const checkoutRequestId = cb.CheckoutRequestID;
        const resultCode = cb.ResultCode;
        const resultDesc = cb.ResultDesc;

        if (!orders[checkoutRequestId]) orders[checkoutRequestId] = { status: "unknown", createdAt: Date.now() };

        if (resultCode === 0) {
            const items = cb?.CallbackMetadata?.Item || [];
            const receipt = items.find(i => i.Name === "MpesaReceiptNumber")?.Value || "";
            const amount = items.find(i => i.Name === "Amount")?.Value || orders[checkoutRequestId].amount || 0;
            const phone = items.find(i => i.Name === "PhoneNumber")?.Value || orders[checkoutRequestId].phone || "";
            orders[checkoutRequestId] = { status: "success", receipt, amount, phone, resultDesc };
            console.log("Payment success for:", checkoutRequestId, receipt);
        } else {
            orders[checkoutRequestId] = { status: "failed", resultDesc };
            console.log("Payment failed for:", checkoutRequestId, resultDesc);
        }

        res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    } catch (e) {
        console.error("Callback handling error:", e);
        res.json({ ResultCode: 0, ResultDesc: "Accepted" });
    }
});

// Check payment status
app.get("/status", (req, res) => {
    const q = req.query.checkoutRequestId;
    if (!q) return res.status(400).json({ success: false, message: "checkoutRequestId required" });
    const order = orders[q];
    if (!order) return res.json({ success: false, status: "notfound" });
    res.json({ success: true, status: order.status, details: order });
});

app.listen(PORT, () => {
    console.log(`M-Pesa server running on port ${PORT} (callback base: ${callbackBase})`);
});
