const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
const PDFDocument = require('pdfkit');

const app = express();
const port = process.env.PORT || 3000;

// Email Configuration (Dynamically handles Brevo HTTP API, Gmail, and Office365)
const https = require('https');

function sendBrevoEmail({ to, subject, htmlContent, senderName, senderEmail, attachments }) {
  return new Promise((resolve, reject) => {
    const apiKey = process.env.BREVO_API_KEY;
    const sEmail = process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_USER || process.env.GMAIL_USER || 'rameshas2105@gmail.com';
    const sName = senderName || 'IIBS IT Department';

    const toArray = Array.isArray(to) ? to.map(e => (typeof e === 'string' ? { email: e } : e)) : [{ email: to }];

    const payload = {
      sender: { name: sName, email: sEmail },
      to: toArray,
      subject: subject,
      htmlContent: htmlContent
    };

    if (attachments && Array.isArray(attachments) && attachments.length > 0) {
      payload.attachment = attachments.map(att => ({
        name: att.filename,
        content: att.content ? (Buffer.isBuffer(att.content) ? att.content.toString('base64') : Buffer.from(att.content).toString('base64')) : undefined
      })).filter(a => a.content);
    }

    const payloadStr = JSON.stringify(payload);

    const req = https.request('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        'accept': 'application/json',
        'Content-Length': Buffer.byteLength(payloadStr)
      },
      timeout: 10000
    }, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            resolve({ success: true });
          }
        } else {
          reject(new Error(`Brevo API error ${res.statusCode}: ${data}`));
        }
      });
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Brevo API request timed out'));
    });

    req.on('error', (err) => reject(err));
    req.write(payloadStr);
    req.end();
  });
}

function getTransporter() {
  const emailUser = (process.env.EMAIL_USER || process.env.GMAIL_USER || '').trim();
  const emailPass = (process.env.EMAIL_PASS || process.env.GMAIL_PASS || '').trim().replace(/\s+/g, '');
  const isGmail = emailUser.toLowerCase().includes('@gmail.com');

  if (isGmail) {
    return nodemailer.createTransport({
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: {
        user: emailUser,
        pass: emailPass
      },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000
    });
  }

  return nodemailer.createTransport({
    host: 'smtp.office365.com',
    port: 587,
    secure: false,
    requireTLS: true,
    auth: {
      user: emailUser,
      pass: emailPass
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });
}

const transporter = getTransporter();

// Unified mail sender that prefers Brevo HTTP API (never blocked by Render) and falls back to nodemailer
async function dispatchEmail(mailOptions) {
  const brevoApiKey = (process.env.BREVO_API_KEY || '').trim();
  if (brevoApiKey) {
    try {
      console.log('Dispatching email via Brevo HTTPS API...');
      const result = await sendBrevoEmail({
        to: mailOptions.to,
        subject: mailOptions.subject,
        htmlContent: mailOptions.html || mailOptions.text,
        senderName: 'IIBS IT Department',
        senderEmail: process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_USER || process.env.GMAIL_USER || 'rameshas2105@gmail.com',
        attachments: mailOptions.attachments
      });
      console.log('Email successfully sent via Brevo:', result.messageId || 'OK');
      return result;
    } catch (brevoErr) {
      console.error('Brevo API send failed:', brevoErr.message);
      throw new Error(`Brevo API Error: ${brevoErr.message}`);
    }
  }

  console.log('BREVO_API_KEY not found in environment. Falling back to SMTP transporter...');
  return await transporter.sendMail(mailOptions);
}

// Function to send resolution email
async function sendResolutionEmail(ticket) {
  if (!ticket.email) {
    console.warn('Ticket has no email address. Skipping email notification.');
    return;
  }

  const emailUser = process.env.EMAIL_USER || process.env.GMAIL_USER || 'no-reply@iibs.edu.in';
  const mailOptions = {
    from: `"IIBS IT Helpdesk" <${emailUser}>`,
    to: ticket.email,
    subject: `Ticket Resolved: ${ticket.ticket_id} - ${ticket.ticket_type}`,
    html: `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
        <div style="background-color: #0f172a; padding: 20px; text-align: center;">
          <h2 style="color: #fff; margin: 0;">IIBS IT Helpdesk</h2>
        </div>
        <div style="padding: 20px;">
          <h3 style="color: #10b981; margin-top: 0;">Your Ticket has been Resolved!</h3>
          <p>Dear <strong>${ticket.name}</strong>,</p>
          <p>We are pleased to inform you that your service request has been marked as resolved by our IT Admin team.</p>
          
          <div style="background-color: #f8fafc; border-left: 4px solid #3b82f6; padding: 15px; margin: 20px 0; border-radius: 4px;">
            <p style="margin: 0 0 10px 0;"><strong>Ticket ID:</strong> ${ticket.ticket_id}</p>
            <p style="margin: 0 0 10px 0;"><strong>Category:</strong> ${ticket.ticket_type}</p>
            <p style="margin: 0;"><strong>Resolution Notes:</strong><br/> ${ticket.resolution || 'No specific notes provided.'}</p>
          </div>
          
          <h4 style="color: #334155; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px;">We Value Your Feedback!</h4>
          <p style="font-size: 0.95rem;">Please reply directly to this email with your feedback.</p>
          
          <p style="margin-top: 30px; font-size: 0.9rem; color: #64748b;">
            Best Regards,<br/>
            <strong>IIBS IT Department</strong>
          </p>
        </div>
      </div>
    `
  };

  try {
    await dispatchEmail(mailOptions);
    console.log(`Resolution email sent to ${ticket.email} for ticket ${ticket.ticket_id}`);
  } catch (err) {
    console.error('Error sending resolution email:', err);
  }
}

// --- SECURITY HEADERS ---
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// --- SENSITIVE ASSET ACCESS PROTECTION ---
// Block direct web downloads of sensitive spreadsheets, confidential docs, server scripts, and official signature assets
const BLOCKED_EXTENSIONS = ['.xlsx', '.xls', '.docx', '.doc', '.csv', '.env', '.git', '.sql', '.bak', '.log', '.key'];
const BLOCKED_FILES = new Set([
  'executive_director_seal.png',
  'signature_stamp_transparent.png',
  'signature_stamp_transparent_cropped.png',
  'signature_transparent.png',
  'signature_transparent_cropped.png',
  'headers.csv',
  'package.json',
  'package-lock.json',
  'server.js',
  'import.js',
  'import_stock_register.js',
  'migrate_data.js',
  'migrate_laptops.js',
  'push_2023.js',
  'read_2023.js',
  'search_letter_2024.js',
  'fix_letters_2024.js',
  'fix_admin.js',
  'inspect_stock.js',
  'dump_stock.js',
  'test-email.js'
]);

app.use((req, res, next) => {
  const cleanPath = decodeURIComponent(req.path || '').toLowerCase();
  const filename = path.basename(cleanPath);
  const ext = path.extname(cleanPath);

  if (BLOCKED_EXTENSIONS.includes(ext) || BLOCKED_FILES.has(filename)) {
    return res.status(403).json({ error: 'Access Denied: Protected Asset' });
  }
  next();
});

// Middleware
app.use(helmet({ contentSecurityPolicy: false }));
const allowedOrigins = [
  'https://iibsservicerequest.onrender.com',
  'http://localhost:3000',
  'http://127.0.0.1:3000'
];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  }
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true })); // Added for HTML form submissions
app.use(express.static(__dirname)); // Static public files

// --- AUTHENTICATION & SESSION MANAGEMENT ---
const AUTH_SECRET = process.env.AUTH_SECRET || process.env.ADMIN_PASSWORD || 'iibs_secure_auth_session_secret_2025';
const ADMIN_PASS = process.env.ADMIN_PASSWORD || 'admin123';
const STAFF_PASS = process.env.STAFF_PASSWORD || 'iibs@2025';
if (!process.env.AUTH_SECRET || !process.env.ADMIN_PASSWORD || !process.env.STAFF_PASSWORD) {
  console.warn('[SECURITY WARNING] Using default fallback auth credentials/secret. Set AUTH_SECRET, ADMIN_PASSWORD, and STAFF_PASSWORD in environment variables.');
}

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10, // Limit each IP to 10 login requests per window
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again after 15 minutes.' }
});

function generateAuthToken(role) {
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000; // 7 days validity
  const payload = `${role}:${expiresAt}`;
  const signature = crypto.createHmac('sha256', AUTH_SECRET).update(payload).digest('hex');
  return Buffer.from(`${payload}:${signature}`).toString('base64url');
}

function verifyAuthToken(token) {
  if (!token) return null;
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split(':');
    if (parts.length !== 3) return null;
    const [role, expiresAtStr, signature] = parts;
    const expiresAt = parseInt(expiresAtStr, 10);
    if (isNaN(expiresAt) || Date.now() > expiresAt) return null;

    const expectedSig = crypto.createHmac('sha256', AUTH_SECRET).update(`${role}:${expiresAtStr}`).digest('hex');
    const sigBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSig);
    if (sigBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
      return { role, expiresAt };
    }
  } catch (e) {
    return null;
  }
  return null;
}

function requireAuth(req, res, next) {
  const authHeader = req.headers['authorization'] || req.headers['x-api-key'] || req.query.auth_token;
  let token = '';
  if (authHeader && typeof authHeader === 'string') {
    if (authHeader.startsWith('Bearer ')) {
      token = authHeader.slice(7).trim();
    } else {
      token = authHeader.trim();
    }
  }

  const user = verifyAuthToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized: Authentication required' });
  }
  req.user = user;
  next();
}

// Auth API Endpoints
app.post('/api/auth/login', loginLimiter, (req, res) => {
  const { password } = req.body;
  if (!password) {
    return res.status(400).json({ error: 'Password is required' });
  }
  if (password === ADMIN_PASS) {
    const token = generateAuthToken('admin');
    return res.json({ success: true, token, role: 'admin' });
  }
  if (password === STAFF_PASS) {
    const token = generateAuthToken('staff');
    return res.json({ success: true, token, role: 'staff' });
  }
  return res.status(401).json({ error: 'Invalid password' });
});

app.get('/api/auth/verify', (req, res) => {
  const authHeader = req.headers['authorization'] || req.headers['x-api-key'] || req.query.auth_token;
  let token = '';
  if (authHeader && typeof authHeader === 'string') {
    token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : authHeader.trim();
  }
  const user = verifyAuthToken(token);
  if (user) {
    return res.json({ valid: true, role: user.role });
  }
  return res.status(401).json({ valid: false, error: 'Invalid or expired token' });
});

// --- FILE UPLOAD (Vercel Compatible) ---
// Vercel serverless functions cannot write to the local disk permanently.
// We use memory storage and encode to Base64 to save directly in MongoDB.
const storage = multer.memoryStorage();
const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB max file size
});

// MongoDB Connection (Force Google DNS locally to bypass Windows SRV bug)
if (process.env.NODE_ENV !== 'production' && process.env.VERCEL !== '1') {
  const dns = require('dns');
  dns.setServers(['8.8.8.8', '8.8.4.4']);
}

const mongoUri = process.env.MONGODB_URI || 'mongodb+srv://iibs:iibspassword123@cluster0.tx3p15k.mongodb.net/iibs?appName=Cluster0';
let cachedDb = null;
async function connectToDatabase() {
  if (cachedDb) return cachedDb;
  const client = await mongoose.connect(mongoUri, { serverSelectionTimeoutMS: 5000 });
  cachedDb = client;
  return cachedDb;
}

app.use(async (req, res, next) => {
  try {
    await connectToDatabase();
    next();
  } catch (err) {
    console.error('Database connection error:', err);
    res.status(500).json({ error: 'Database connection failed' });
  }
});

// =======================
// MONGOOSE MODELS
// =======================

const ticketSchema = new mongoose.Schema({
  ticket_id: { type: String, unique: true },
  name: String,
  iibs_id: String,
  role: String,
  department: String,
  course: String,
  classroom: String,
  contact: String,
  email: String,
  ticket_type: String,
  quantity: { type: Number, default: 1 },
  other_request: String,
  status: { type: String, default: 'open' },
  resolution: String,
  attended_by: String,
  cctv_approver_email: String,
  approval_mail_sent: { type: Boolean, default: false },
  attachment_url: String,
  created_at: { type: Date, default: Date.now }
});
const Ticket = mongoose.model('Ticket', ticketSchema);

const inventorySchema = new mongoose.Schema({
  id: { type: String, default: () => crypto.randomUUID(), unique: true },
  date: { type: Date, default: Date.now },
  particulars: { type: String, default: '' },
  opening_stock: { type: Number, default: 0 },
  arrivals: { type: Number, default: 0 },
  issues: { type: Number, default: 0 },
  closing_stock: { type: Number, default: 0 },
  serial_numbers: { type: String, default: '' },
  vendor_name: { type: String, default: '' },
  bill_no: { type: String, default: '' },
  bill_date: { type: Date },
  bill_amount: { type: Number, default: 0 },
  department: { type: String, default: '' },
  assigned_to: { type: String, default: '' },
  issue_date: { type: Date },
  status: { type: String, default: 'In Stock' },
  remarks: { type: String, default: '' },
  last_updated: { type: Date, default: Date.now }
});
const Inventory = mongoose.model('Inventory', inventorySchema);

const procurementSchema = new mongoose.Schema({
  doc_type: { type: String, enum: ['RFQ', 'PO'], required: true },
  ref_id: { type: String, unique: true, required: true },
  vendor_name: { type: String, required: true },
  vendor_email: { type: String, required: true },
  date: { type: Date, default: Date.now },
  items: [{
    description: String,
    quantity: Number,
    unit_price: Number,
    total: Number
  }],
  total_amount: Number,
  remarks: String,
  status: { type: String, default: 'Sent' },
  replies: [{
    date: Date,
    from: String,
    subject: String,
    body: String,
    attachments: [{
      filename: String,
      contentType: String,
      content: String
    }]
  }]
});
const Procurement = mongoose.model('Procurement', procurementSchema);

const quotationSchema = new mongoose.Schema({
  sheet_name: { type: String, default: '' },
  vendor_name: { type: String, required: true },
  vendor_address: { type: String, default: '' },
  quote_date: { type: String, default: '' },
  client_name: { type: String, default: 'International Institute of Business Studies' },
  client_address: { type: String, default: 'Bangalore' },
  items: [{
    slNo: Number,
    product: String,
    description: String,
    hsn: String,
    quantity: Number,
    rate: Number,
    total: Number,
    gst: Number,
    amount: Number
  }],
  total_amount: { type: Number, default: 0 },
  amount_in_words: { type: String, default: '' },
  delivery_terms: { type: String, default: 'Delivery: within 7 working days' },
  terms: [String],
  source: { type: String, default: 'excel' }, // 'excel' or 'created'
  created_at: { type: Date, default: Date.now }
});
const Quotation = mongoose.models.Quotation || mongoose.model('Quotation', quotationSchema);


const stockLogSchema = new mongoose.Schema({
  id: { type: String, default: () => crypto.randomUUID(), unique: true },
  item_id: String,
  item_name: String,
  action: String,
  amount: Number,
  remarks: String,
  supplier_name: String,
  purchase_cost: Number,
  bill_photo_url: String,
  created_at: { type: Date, default: Date.now }
});
const StockLog = mongoose.models.StockLog || mongoose.model('StockLog', stockLogSchema);

const laptopEligibilitySchema = new mongoose.Schema({
  slNo: { type: Number, default: 0 },
  name: { type: String, required: true },
  course: { type: String, required: true },
  status: { type: String, default: 'Pending' },
  serialNo: { type: String, default: '' },
  laptopModel: { type: String, default: '' },
  givenDate: { type: String, default: '' },
  returnDate: { type: String, default: '' },
  mobile: { type: String, default: '' },
  department: { type: String, default: '' },
  placeOfWorking: { type: String, default: '' },
  acceptanceLink: { type: String, default: '' },
  signature: { type: String, default: '' },
  letter_file_url: { type: String, default: '' },
  updatedAt: { type: Date, default: Date.now }
});

laptopEligibilitySchema.pre('save', async function() {
  if (!this.slNo || this.slNo === 0) {
    const maxDoc = await this.constructor.findOne({ course: this.course }).sort({ slNo: -1 });
    this.slNo = (maxDoc && maxDoc.slNo ? maxDoc.slNo : 0) + 1;
  }
});

const LaptopEligibility = mongoose.models.LaptopEligibility || mongoose.model('LaptopEligibility', laptopEligibilitySchema);

const vendorReportSchema = new mongoose.Schema({
  vendor_name: { type: String, required: true },
  vendor_email: { type: String, required: true },
  service_date: { type: Date, required: true },
  service_details: { type: String, required: true },
  contact_person: { type: String, required: true },
  technician_name: { type: String, required: true },
  cc_email: { type: String, default: '' },
  remarks: { type: String, default: '' },
  created_at: { type: Date, default: Date.now }
});
const VendorReport = mongoose.models.VendorReport || mongoose.model('VendorReport', vendorReportSchema);

const mobileRegisterSchema = new mongoose.Schema({
  name: { type: String, required: true },
  mobile_model: { type: String, required: true },
  designation: { type: String, required: true },
  date_issue: { type: String, required: true },
  date_return: { type: String, default: '' },
  imei1: { type: String, required: true },
  imei2: { type: String, default: '' },
  phone: { type: String, required: true },
  with_charger: { type: Boolean, default: false },
  created_at: { type: Date, default: Date.now }
});
const MobileRegister = mongoose.models.MobileRegister || mongoose.model('MobileRegister', mobileRegisterSchema);

const bunkStaffSchema = new mongoose.Schema({
  emp_id: { type: Number },
  name: { type: String, required: true },
  role: { type: String, required: true },
  shiftCode: { type: String, required: true },
  shift: { type: String, required: true },
  time: { type: String, required: true },
  date: { type: String },
  in: { type: String, default: '--:--' },
  out: { type: String, default: '--:--' },
  hours: { type: String, default: '--' },
  status: { type: String, default: 'Scheduled' },
  created_at: { type: Date, default: Date.now }
});
const BunkStaff = mongoose.models.BunkStaff || mongoose.model('BunkStaff', bunkStaffSchema);

// =======================
// API ENDPOINTS
// =======================

// --- TICKETS ---

app.post(['/api/tickets', '/tickets'], async (req, res) => {
  try {
    const newTicket = new Ticket(req.body);
    await newTicket.save();
    
    // --- CCTV APPROVAL EMAIL ---
    if (req.body.ticket_type === 'CCTV Footage Checking' && req.body.cctvApprover) {
      const host = req.headers.host || 'iibsservicerequest.onrender.com';
      const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'https';
      const approveUrl = `${protocol}://${host}/api/tickets/approve/${newTicket.ticket_id}`;
      const senderEmail = process.env.EMAIL_USER || process.env.GMAIL_USER || 'no-reply@iibs.edu.in';
      const mailOptions = {
        from: `"IIBS IT Helpdesk" <${senderEmail}>`,
        to: req.body.cctvApprover,
        subject: `ACTION REQUIRED: CCTV Footage Approval - ${newTicket.ticket_id}`,
        html: `
          <div style="font-family: 'Segoe UI', Arial, sans-serif; padding: 20px; color: #333; border: 1px solid #ddd; max-width: 500px; border-radius: 8px;">
            <h2 style="color: #0f172a; margin-top: 0;">CCTV Footage Request</h2>
            <p style="font-size: 1.05rem;"><strong>Requested By:</strong> ${newTicket.name} (${newTicket.role})</p>
            <div style="background: #f1f5f9; padding: 15px; border-left: 4px solid #3b82f6; border-radius: 6px; margin: 15px 0;">
              <strong style="display: block; margin-bottom: 5px;">Footage Details:</strong>
              <span style="color: #475569;">${newTicket.other_request}</span>
            </div>
            <p>Please review this request and submit your official decision.</p>
            <br/>
            <a href="${approveUrl}" style="background-color: #4f46e5; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold; display: inline-block;">Review & Approve/Reject</a>
          </div>
        `
      };
      
      try {
        await dispatchEmail(mailOptions);
        newTicket.cctv_approver_email = req.body.cctvApprover;
        newTicket.approval_mail_sent = true;
        await newTicket.save();
      } catch (err) {
        console.error('Error sending CCTV approval email:', err);
        newTicket.resolution = `[System Error: Failed to send email to ${req.body.cctvApprover} - ${err.message}]\n` + (newTicket.resolution || '');
        await newTicket.save();
      }
    }
    
    res.status(201).json([newTicket]); 
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/tickets/approve/:ticket_id', async (req, res) => {
  try {
    const ticketId = req.params.ticket_id;
    const ticket = await Ticket.findOne({ ticket_id: ticketId });
    
    if (!ticket) {
      return res.status(404).send('<h1>Ticket not found</h1>');
    }
    
    // If it's already approved or rejected, just show a message.
    const isApproved = ticket.status === 'approved';
    const isRejected = ticket.status === 'rejected';
    if (isApproved || isRejected) {
      return res.send(`
        <div style="font-family: 'Segoe UI', Arial, sans-serif; padding: 40px; text-align: center; color: #333; max-width: 600px; margin: 0 auto;">
          <div style="background: white; padding: 30px; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); border: 1px solid #e2e8f0;">
            <h1 style="color: ${isApproved ? '#10b981' : '#ef4444'}; margin-top: 0;">${isApproved ? '✅ Already Approved' : '❌ Already Rejected'}</h1>
            <p>This ticket was previously processed.</p>
            <p style="color: #64748b; font-size: 0.9rem; margin-bottom: 0;">You may close this window.</p>
          </div>
        </div>
      `);
    }

    res.send(`
      <div style="font-family: 'Segoe UI', Arial, sans-serif; padding: 40px; text-align: center; color: #333; max-width: 600px; margin: 0 auto;">
        <div style="background: white; padding: 30px; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); border: 1px solid #e2e8f0;">
          <h1 style="color: #4f46e5; margin-top: 0;">CCTV Footage Request</h1>
          <p style="font-size: 1.1rem; color: #475569;">Please review the requested footage details and decide to approve or reject.</p>
          
          <div style="text-align: left; background: #f8fafc; padding: 20px; border-radius: 8px; border-left: 4px solid #3b82f6; margin: 25px 0;">
            <h3 style="margin-top: 0; color: #0f172a; margin-bottom: 15px;">Ticket Details</h3>
            <p style="margin: 8px 0;"><strong>Ticket ID:</strong> ${ticket.ticket_id}</p>
            <p style="margin: 8px 0;"><strong>Requested By:</strong> ${ticket.name} (${ticket.role})</p>
            <p style="margin: 8px 0;"><strong>Contact:</strong> ${ticket.contact}</p>
            <p style="margin: 8px 0;"><strong>Footage Details:</strong><br/> <span style="display: inline-block; margin-top: 5px; color: #475569;">${ticket.other_request}</span></p>
          </div>
          
          <form method="POST" action="/api/tickets/approve/${ticket.ticket_id}" style="text-align: left;">
            <label style="display: block; font-weight: 600; margin-bottom: 8px; color: #334155;">Remarks (Optional):</label>
            <textarea name="remarks" rows="3" style="width: 100%; box-sizing: border-box; padding: 10px; border: 1px solid #cbd5e1; border-radius: 6px; margin-bottom: 20px; font-family: inherit;" placeholder="Type any comments here..."></textarea>
            
            <div style="display: flex; gap: 15px;">
              <button type="submit" name="action" value="approve" style="flex: 1; background-color: #10b981; color: white; padding: 14px; border: none; border-radius: 6px; font-size: 1.1rem; font-weight: 600; cursor: pointer;">✅ Approve</button>
              <button type="submit" name="action" value="reject" style="flex: 1; background-color: #ef4444; color: white; padding: 14px; border: none; border-radius: 6px; font-size: 1.1rem; font-weight: 600; cursor: pointer;">❌ Reject</button>
            </div>
          </form>
        </div>
      </div>
    `);
  } catch (err) {
    res.status(500).send('<h1>Error loading request</h1>');
  }
});

app.post('/api/tickets/approve/:ticket_id', async (req, res) => {
  try {
    const ticketId = req.params.ticket_id;
    const { action, remarks } = req.body;
    
    const ticket = await Ticket.findOne({ ticket_id: ticketId });
    if (!ticket) {
      return res.status(404).send('<h1>Ticket not found</h1>');
    }

    const existingRes = ticket.resolution ? ticket.resolution + '\n\n' : '';
    const remarkText = remarks ? ` - Remarks: ${remarks}` : '';

    if (action === 'approve') {
      ticket.status = 'approved';
      ticket.resolution = `✅ APPROVED for CCTV Check${remarkText}\n\n${existingRes}`;
      if (ticket.cctv_approver_email) ticket.attended_by = ticket.cctv_approver_email;
    } else if (action === 'reject') {
      ticket.status = 'rejected';
      ticket.resolution = `❌ REJECTED for CCTV Check${remarkText}\n\n${existingRes}`;
      if (ticket.cctv_approver_email) ticket.attended_by = ticket.cctv_approver_email;
    }

    await ticket.save();

    res.send(`
      <div style="font-family: 'Segoe UI', Arial, sans-serif; padding: 40px; text-align: center; color: #333; max-width: 600px; margin: 0 auto;">
        <div style="background: white; padding: 30px; border-radius: 12px; box-shadow: 0 4px 6px rgba(0,0,0,0.1); border: 1px solid #e2e8f0;">
          <h1 style="color: ${action === 'approve' ? '#10b981' : '#ef4444'}; margin-top: 0;">${action === 'approve' ? '✅ Request Approved' : '❌ Request Rejected'}</h1>
          <p style="font-size: 1.1rem; color: #475569;">The decision has been recorded and the IT team will be notified.</p>
          <p style="color: #64748b; font-size: 0.9rem; margin-bottom: 0;">You may now close this window.</p>
        </div>
      </div>
    `);
  } catch (err) {
    res.status(500).send('<h1>Error processing approval</h1>');
  }
});

app.get(['/api/tickets', '/tickets'], requireAuth, async (req, res) => {
  try {
    const tickets = await Ticket.find().sort({ date: -1 });
    res.json(tickets);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put(['/api/tickets/:ticket_id', '/tickets/:ticket_id'], requireAuth, async (req, res) => {
  try {
    // Check existing ticket status before updating
    const existingTicket = await Ticket.findOne({ ticket_id: req.params.ticket_id });
    const wasResolved = existingTicket && existingTicket.status === 'resolved';

    const updated = await Ticket.findOneAndUpdate(
      { ticket_id: req.params.ticket_id }, 
      req.body, 
      { new: true }
    );

    // If it wasn't resolved before, but is resolved now, trigger the email
    if (!wasResolved && updated.status === 'resolved') {
      // Must await the email in Vercel, otherwise the lambda terminates before sending
      await sendResolutionEmail(updated).catch(console.error);
    }

    res.json([updated]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete(['/api/tickets/:ticket_id', '/tickets/:ticket_id'], requireAuth, async (req, res) => {
  try {
    const deleted = await Ticket.findOneAndDelete({ ticket_id: req.params.ticket_id });
    if (!deleted) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    res.json({ success: true, message: 'Ticket deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- INVENTORY ---

app.post('/api/inventory/import', requireAuth, async (req, res) => {
  try {
    const items = req.body;
    let inserted = 0;
    for (const item of items) {
      if (!item.id) item.id = 'INV-' + Date.now() + Math.floor(Math.random() * 1000);
      
      const existing = await Inventory.findOne({ item_name: item.item_name });
      if (!existing) {
        const newItem = new Inventory({ ...item, last_updated: new Date() });
        await newItem.save();
        inserted++;
      } else {
        // If it exists, we just append to the history and update quantity
        if (item.history && item.history.length > 0) {
           existing.history = existing.history.concat(item.history);
           existing.quantity = item.quantity;
           existing.last_updated = new Date();
           await existing.save();
           inserted++;
        }
      }
    }
    res.json({ success: true, inserted });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post(['/api/inventory', '/inventory'], requireAuth, async (req, res) => {
  try {
    if (Array.isArray(req.body)) {
      const itemsToInsert = req.body.map(item => ({
        ...item,
        id: item.id || crypto.randomUUID(),
        last_updated: new Date()
      }));
      const created = await Inventory.insertMany(itemsToInsert);
      return res.status(201).json(created);
    }
    const newItem = new Inventory({ ...req.body, last_updated: new Date() });
    await newItem.save();
    res.status(201).json([newItem]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get(['/api/inventory', '/inventory'], requireAuth, async (req, res) => {
  try {
    const items = await Inventory.find().sort({ item_name: 1 });
    res.json(items);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put(['/api/inventory/:id', '/inventory/:id'], requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const filter = mongoose.Types.ObjectId.isValid(id) ? { $or: [{ id: id }, { _id: id }] } : { id: id };
    const updated = await Inventory.findOneAndUpdate(
      filter, 
      { ...req.body, last_updated: new Date() }, 
      { new: true }
    );
    res.json([updated]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/inventory/:id', requireAuth, async (req, res) => {
  try {
    const id = req.params.id;
    const filter = mongoose.Types.ObjectId.isValid(id) ? { $or: [{ id: id }, { _id: id }] } : { id: id };
    await Inventory.findOneAndDelete(filter);
    await StockLog.deleteMany({ item_id: id });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- STOCK LOGS ---

app.post('/api/stock_log', requireAuth, async (req, res) => {
  try {
    const newLog = new StockLog(req.body);
    await newLog.save();
    res.status(201).json([newLog]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/stock_log', requireAuth, async (req, res) => {
  try {
    const itemId = req.query.item_id;
    let query = {};
    if (itemId) query.item_id = itemId;
    const logs = await StockLog.find(query).sort({ created_at: -1 });
    res.json(logs);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- FILE UPLOAD ---

app.post(['/api/upload', '/upload'], upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }
  const base64Image = req.file.buffer.toString('base64');
  const mimeType = req.file.mimetype;
  const publicUrl = `data:${mimeType};base64,${base64Image}`;
  res.json({ publicUrl });
});

// --- LAPTOP ELIGIBILITY ---

app.get('/api/laptop/search', async (req, res) => {
  try {
    const { name, course } = req.query;
    if (!name || !course) return res.status(400).json({ error: 'Name and course are required' });
    
    // Case insensitive regex search for name
    const student = await LaptopEligibility.findOne({
      name: new RegExp(`^${name}$`, 'i'),
      course: course
    });
    
    if (!student) {
      return res.status(404).json({ error: 'Student not found in eligibility list' });
    }
    
    res.json(student);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/laptop/list', requireAuth, async (req, res) => {
  try {
    // Sort so items with valid slNo > 0 come in ascending numerical order, and any legacy/unassigned records come last
    const laptops = await LaptopEligibility.aggregate([
      {
        $addFields: {
          sortPriority: {
            $cond: [{ $and: [{ $ne: ['$slNo', null] }, { $gt: ['$slNo', 0] }] }, 1, 2]
          }
        }
      },
      {
        $sort: {
          course: 1,
          sortPriority: 1,
          slNo: 1,
          _id: 1
        }
      },
      {
        $project: { sortPriority: 0 }
      }
    ]);
    res.json(laptops);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Add new laptop record manually
app.post('/api/laptop/add', requireAuth, async (req, res) => {
  try {
    const { slNo, name, course, status, serialNo, laptopModel, mobile, department, placeOfWorking, givenDate, returnDate } = req.body;
    if (!name || !course) {
      return res.status(400).json({ error: 'Name and Course are required' });
    }
    let finalStatus = status || 'Pending';
    let finalGivenDate = givenDate || '';
    if (serialNo && serialNo.trim() !== '' && (!status || status === 'Pending')) {
      finalStatus = 'Received';
      if (!finalGivenDate) finalGivenDate = new Date().toLocaleDateString('en-GB');
    }
    // Calculate next slNo for this course if not provided
    let finalSlNo = slNo;
    if (finalSlNo === undefined || finalSlNo === null || finalSlNo === 0) {
      const maxRecord = await LaptopEligibility.findOne({ course }).sort({ slNo: -1 });
      finalSlNo = (maxRecord && maxRecord.slNo ? maxRecord.slNo : 0) + 1;
    }

    const newRecord = new LaptopEligibility({
      slNo: finalSlNo, name, course, status: finalStatus, serialNo, laptopModel, mobile: mobile || '', department: department || '', placeOfWorking: placeOfWorking || '', givenDate: finalGivenDate, returnDate,
      letter_file_url: req.body.letter_file_url || ''
    });
    await newRecord.save();
    res.json({ success: true, message: 'Record added successfully', data: newRecord });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/laptop/update', requireAuth, async (req, res) => {
  try {
    const { id, status, name, serialNo, mobile, department, placeOfWorking, givenDate, returnDate, laptopModel, acceptanceLink, letter_file_url, signature } = req.body;
    if (!id) return res.status(400).json({ error: 'ID is required' });
    
    const updateData = { updatedAt: new Date() };

    if (status !== undefined) {
      if (!['Pending', 'Received', 'Cancel', 'Purchased'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
      }
      updateData.status = status;
    }

    if (name !== undefined) updateData.name = name;
    if (serialNo !== undefined) {
      updateData.serialNo = serialNo;
      // Auto mark as Received (Issued) when serialNo is provided and non-empty
      if (serialNo.trim() !== '' && (status === undefined || status === 'Pending')) {
        updateData.status = 'Received';
        if (!givenDate) {
          updateData.givenDate = new Date().toLocaleDateString('en-GB');
        }
      }
    }
    if (mobile !== undefined) updateData.mobile = mobile;
    if (department !== undefined) updateData.department = department;
    if (placeOfWorking !== undefined) updateData.placeOfWorking = placeOfWorking;
    if (givenDate !== undefined) updateData.givenDate = givenDate;
    if (returnDate !== undefined) updateData.returnDate = returnDate;
    if (laptopModel !== undefined) updateData.laptopModel = laptopModel;
    if (letter_file_url !== undefined) updateData.letter_file_url = letter_file_url;
    if (signature !== undefined) updateData.signature = signature;
    if (acceptanceLink !== undefined) updateData.acceptanceLink = acceptanceLink;

    let student = null;
    if (mongoose.Types.ObjectId.isValid(id)) {
      student = await LaptopEligibility.findByIdAndUpdate(
        id,
        updateData,
        { new: true }
      );
    } else {
      // For embedded local records (e.g. rec_ug_2026_*, rec_2026_*), find by name or upsert
      const filter = req.body.name ? { name: req.body.name } : { _id: id };
      student = await LaptopEligibility.findOneAndUpdate(
        filter,
        { ...req.body, ...updateData },
        { new: true, upsert: true, setDefaultsOnInsert: true }
      );
    }
    
    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }
    
    res.json(student);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/laptop/:id', requireAuth, async (req, res) => {
  try {
    const result = await LaptopEligibility.findByIdAndDelete(req.params.id);
    if (!result) return res.status(404).json({ error: 'Record not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/laptop/import', requireAuth, async (req, res) => {
  try {
    const records = req.body;
    if (!Array.isArray(records)) return res.status(400).json({ error: 'Array required' });
    
    let inserted = 0;
    for (const rec of records) {
      const existing = await LaptopEligibility.findOne({ name: rec.name, course: rec.course });
      if (!existing) {
        await LaptopEligibility.create(rec);
        inserted++;
      }
    }
    res.json({ success: true, inserted });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/laptop/:id', async (req, res) => {
  try {
    const laptop = await LaptopEligibility.findById(req.params.id);
    if (!laptop) return res.status(404).json({ error: 'Not found' });
    res.json(laptop);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/laptop/accept/:id', async (req, res) => {
  try {
    const laptop = await LaptopEligibility.findById(req.params.id);
    if (!laptop) return res.status(404).json({ error: 'Not found' });
    
    const { serialNo, signature, mobile } = req.body;
    
    if (serialNo && serialNo.trim()) {
      laptop.serialNo = serialNo.trim();
    }
    if (signature) {
      laptop.signature = signature;
    }
    if (mobile !== undefined) {
      laptop.mobile = mobile.trim();
    }
    
    laptop.status = 'Received';
    if (!laptop.givenDate) {
      laptop.givenDate = new Date().toLocaleDateString('en-GB');
    }
    laptop.acceptanceLink = 'Accepted electronically';
    
    await laptop.save();

    // Automatically sync with Stock Register (Inventory) if serialNo is set
    if (laptop.serialNo) {
      try {
        // Find matching inventory stock (e.g. Dell Laptops or item containing laptop model / particular)
        const invItems = await Inventory.find();
        let targetInv = invItems.find(i => 
          (i.particulars && laptop.laptopModel && i.particulars.toLowerCase().includes(laptop.laptopModel.toLowerCase())) ||
          (laptop.laptopModel && i.particulars && laptop.laptopModel.toLowerCase().includes(i.particulars.toLowerCase()))
        );
        
        if (!targetInv && invItems.length > 0) {
          // Fallback to first inventory item with stock available
          targetInv = invItems.find(i => (i.closing_stock || i.quantity || 0) > 0) || invItems[0];
        }

        if (targetInv) {
          // Add serial number to inventory if not already listed
          let currentSerials = targetInv.serial_numbers ? targetInv.serial_numbers.split(/[\n,]+/).map(s => s.trim()).filter(Boolean) : [];
          if (!currentSerials.includes(laptop.serialNo)) {
            currentSerials.push(laptop.serialNo);
            targetInv.serial_numbers = currentSerials.join(', ');
          }
          
          // Increment issues count and recalculate closing stock
          targetInv.issues = (targetInv.issues || 0) + 1;
          const opening = targetInv.opening_stock || 0;
          const arrivals = targetInv.arrivals || 0;
          let total = opening + arrivals;
          if (opening === arrivals && opening > 0) total = opening;
          targetInv.closing_stock = Math.max(0, total - targetInv.issues);
          targetInv.quantity = targetInv.closing_stock;
          targetInv.last_updated = new Date();
          
          await targetInv.save();
        }
      } catch (invErr) {
        console.error('Error auto-syncing with Stock Register:', invErr);
      }
    }

    res.json({ success: true, message: 'Laptop accepted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- VENDOR REPORT ---

app.get('/api/vendor-report', requireAuth, async (req, res) => {
  try {
    const reports = await VendorReport.find().sort({ created_at: -1 });
    res.json(reports);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Download PDF route
app.get('/api/vendor-report/:id/pdf', requireAuth, async (req, res) => {
  try {
    const report = await VendorReport.findById(req.params.id);
    if (!report) return res.status(404).json({ error: 'Report not found' });

    const doc = new PDFDocument({ margins: { top: 140, bottom: 50, left: 50, right: 50 } });
    
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=IIBS_Vendor_Report_${new Date(report.service_date).toISOString().split('T')[0]}.pdf`);
    
    doc.pipe(res);

    // Add Letterhead
    const imagePath = path.join(__dirname, 'letterhead.jpg');
    if (fs.existsSync(imagePath)) {
      doc.image(imagePath, 0, 0, { width: doc.page.width });
    }

    // Draw PDF content
    doc.fontSize(20).font('Helvetica-Bold').fillColor('#0f172a').text('Vendor Service Report', { align: 'center', underline: true });
    doc.moveDown(2);
    
    doc.fontSize(12).fillColor('#333333').font('Helvetica-Bold').text('Date of Service: ', { continued: true }).font('Helvetica').text(new Date(report.service_date).toLocaleDateString('en-IN'));
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').text('Vendor Name: ', { continued: true }).font('Helvetica').text(report.vendor_name);
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').text('Contact Person: ', { continued: true }).font('Helvetica').text(report.contact_person);
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').text('Technician Name: ', { continued: true }).font('Helvetica').text(report.technician_name);
    doc.moveDown(0.5);
    doc.font('Helvetica-Bold').text('Vendor Email: ', { continued: true }).font('Helvetica').text(report.vendor_email);
    doc.moveDown(1.5);
    
    doc.font('Helvetica-Bold').fontSize(14).text('Service Details:');
    doc.moveDown(0.5);
    doc.font('Helvetica').fontSize(12).text(report.service_details, { align: 'justify' });
    doc.moveDown(1.5);

    doc.font('Helvetica-Bold').fontSize(14).text('Remarks:');
    doc.moveDown(0.5);
    doc.font('Helvetica').fontSize(12).text(report.remarks || 'None', { align: 'justify' });
    
    doc.moveDown(4);
    doc.text('-----------------------------------', { align: 'right' });
    doc.font('Helvetica-Bold').text('RAMESH A S', { align: 'right' });
    doc.font('Helvetica').text('IT Admin', { align: 'right' });
    
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get unique vendors for auto-fill dropdown
app.get('/api/vendors', requireAuth, async (req, res) => {
  try {
    const vendors1 = await VendorReport.aggregate([
      { $sort: { created_at: -1 } },
      { $group: {
          _id: "$vendor_name",
          vendor_email: { $first: "$vendor_email" },
          contact_person: { $first: "$contact_person" }
      }}
    ]);
    const vendors2 = await Procurement.aggregate([
      { $sort: { date: -1 } },
      { $group: {
          _id: "$vendor_name",
          vendor_email: { $first: "$vendor_email" }
      }}
    ]);

    const vendorMap = new Map();
    vendors1.forEach(v => vendorMap.set(v._id, v));
    vendors2.forEach(v => {
      if (!vendorMap.has(v._id)) {
        vendorMap.set(v._id, { _id: v._id, vendor_email: v.vendor_email, contact_person: '' });
      } else {
        if (!vendorMap.get(v._id).vendor_email) {
          vendorMap.get(v._id).vendor_email = v.vendor_email;
        }
      }
    });

    res.json(Array.from(vendorMap.values()).map(v => ({
      vendor_name: v._id,
      vendor_email: v.vendor_email,
      contact_person: v.contact_person || ''
    })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/vendor-report', requireAuth, async (req, res) => {
  try {
    const { vendor_name, vendor_email, cc_email, service_date, service_details, contact_person, technician_name, remarks } = req.body;
    
    const newReport = new VendorReport({
      vendor_name,
      vendor_email,
      cc_email,
      service_date,
      service_details,
      contact_person,
      technician_name,
      remarks
    });
    await newReport.save();

    // Generate PDF Buffer
    const pdfBuffer = await new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({ margins: { top: 140, bottom: 50, left: 50, right: 50 } });
        let buffers = [];
        doc.on('data', buffers.push.bind(buffers));
        doc.on('end', () => {
          resolve(Buffer.concat(buffers));
        });

        // Add Letterhead
        const imagePath = path.join(__dirname, 'letterhead.jpg');
        if (fs.existsSync(imagePath)) {
          doc.image(imagePath, 0, 0, { width: doc.page.width });
        }

        // Draw PDF content
        doc.fontSize(20).font('Helvetica-Bold').fillColor('#0f172a').text('Vendor Service Report', { align: 'center', underline: true });
        doc.moveDown(2);
        
        doc.fontSize(12).fillColor('#333333').font('Helvetica-Bold').text('Date of Service: ', { continued: true }).font('Helvetica').text(new Date(service_date).toLocaleDateString('en-IN'));
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Vendor Name: ', { continued: true }).font('Helvetica').text(vendor_name);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Contact Person: ', { continued: true }).font('Helvetica').text(contact_person);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Technician Name: ', { continued: true }).font('Helvetica').text(technician_name);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Vendor Email: ', { continued: true }).font('Helvetica').text(vendor_email);
        doc.moveDown(1.5);
        
        doc.font('Helvetica-Bold').fontSize(14).text('Service Details:');
        doc.moveDown(0.5);
        doc.font('Helvetica').fontSize(12).text(service_details, { align: 'justify' });
        doc.moveDown(1.5);

        doc.font('Helvetica-Bold').fontSize(14).text('Remarks:');
        doc.moveDown(0.5);
        doc.font('Helvetica').fontSize(12).text(remarks || 'None', { align: 'justify' });
        
        doc.moveDown(4);
        doc.text('-----------------------------------', { align: 'right' });
        doc.font('Helvetica-Bold').text('RAMESH A S', { align: 'right' });
        doc.font('Helvetica').text('IT Admin', { align: 'right' });
        
        doc.end();
      } catch (err) {
        reject(err);
      }
    });

    // Send email to vendor with PDF attachment
    const emailUser = process.env.EMAIL_USER || process.env.GMAIL_USER;
    const emailPass = process.env.EMAIL_PASS || process.env.GMAIL_PASS;
    if (emailUser && emailPass && vendor_email) {
      const mailOptions = {
        from: `"IIBS IT Department" <${emailUser}>`,
        to: vendor_email,
        cc: cc_email || undefined,
        bcc: 'sysadmin@iibsonline.com',
        subject: `Service Report - IIBS IT Department`,
        html: `
          <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
            <div style="background-color: #0f172a; padding: 20px; text-align: center;">
              <h2 style="color: #fff; margin: 0;">IIBS IT Service Report</h2>
            </div>
            <div style="padding: 20px;">
              <p>Dear <strong>${vendor_name}</strong>,</p>
              <p>Thank you for providing service at IIBS. Please find the details of the service entry below, as well as an official PDF report attached for your records.</p>
              
              <div style="background-color: #f8fafc; border-left: 4px solid #3b82f6; padding: 15px; margin: 20px 0; border-radius: 4px;">
                <p style="margin: 0 0 10px 0;"><strong>Date of Service:</strong> ${new Date(service_date).toLocaleDateString('en-IN')}</p>
                <p style="margin: 0 0 10px 0;"><strong>Contact Person:</strong> ${contact_person}</p>
                <p style="margin: 0 0 10px 0;"><strong>Technician Name:</strong> ${technician_name}</p>
                <p style="margin: 0 0 10px 0;"><strong>Service Details:</strong><br/> ${service_details}</p>
              </div>
              
              <p style="margin-top: 30px; font-size: 0.9rem; color: #64748b;">
                Best Regards,<br/>
                <strong>IIBS IT Department</strong>
              </p>
            </div>
          </div>
        `,
        attachments: [
          {
            filename: `IIBS_Vendor_Report_${new Date(service_date).toISOString().split('T')[0]}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }
        ]
      };
      
      let emailError = null;
      try {
        await dispatchEmail(mailOptions);
        console.log(`Vendor report email sent to ${vendor_email}`);
      } catch (err) {
        console.error('Error sending vendor report email:', err);
        emailError = err.message;
      }
    }

    res.status(201).json({ success: true, report: newReport, emailError: typeof emailError !== 'undefined' ? emailError : null });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/vendor-report/:id/resend-email', requireAuth, async (req, res) => {
  try {
    const report = await VendorReport.findById(req.params.id);
    if (!report) return res.status(404).json({ error: 'Report not found' });

    const { vendor_name, vendor_email, cc_email, service_date, service_details, contact_person, technician_name, remarks } = report;

    // Generate PDF Buffer
    const pdfBuffer = await new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({ margins: { top: 140, bottom: 50, left: 50, right: 50 } });
        let buffers = [];
        doc.on('data', buffers.push.bind(buffers));
        doc.on('end', () => resolve(Buffer.concat(buffers)));

        // Add Letterhead
        const imagePath = path.join(__dirname, 'letterhead.jpg');
        if (fs.existsSync(imagePath)) {
          doc.image(imagePath, 0, 0, { width: doc.page.width });
        }

        // Draw PDF content
        doc.fontSize(20).font('Helvetica-Bold').fillColor('#0f172a').text('Vendor Service Report', { align: 'center', underline: true });
        doc.moveDown(2);
        
        doc.fontSize(12).fillColor('#333333').font('Helvetica-Bold').text('Date of Service: ', { continued: true }).font('Helvetica').text(new Date(service_date).toLocaleDateString('en-IN'));
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Vendor Name: ', { continued: true }).font('Helvetica').text(vendor_name);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Contact Person: ', { continued: true }).font('Helvetica').text(contact_person);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Technician Name: ', { continued: true }).font('Helvetica').text(technician_name);
        doc.moveDown(0.5);
        doc.font('Helvetica-Bold').text('Vendor Email: ', { continued: true }).font('Helvetica').text(vendor_email);
        doc.moveDown(1.5);
        
        doc.font('Helvetica-Bold').fontSize(14).text('Service Details:');
        doc.moveDown(0.5);
        doc.font('Helvetica').fontSize(12).text(service_details, { align: 'justify' });
        doc.moveDown(1.5);

        doc.font('Helvetica-Bold').fontSize(14).text('Remarks:');
        doc.moveDown(0.5);
        doc.font('Helvetica').fontSize(12).text(remarks || 'None', { align: 'justify' });
        
        doc.moveDown(4);
        doc.text('-----------------------------------', { align: 'right' });
        doc.font('Helvetica-Bold').text('RAMESH A S', { align: 'right' });
        doc.font('Helvetica').text('IT Admin', { align: 'right' });
        
        doc.end();
      } catch (err) {
        reject(err);
      }
    });

    // Send email to vendor with PDF attachment
    const emailUser = process.env.EMAIL_USER || process.env.GMAIL_USER;
    const emailPass = process.env.EMAIL_PASS || process.env.GMAIL_PASS;
    if (!emailUser || !emailPass || !vendor_email) {
       return res.status(400).json({ error: 'Email configuration missing or vendor has no email.' });
    }

    const mailOptions = {
      from: `"IIBS IT Department" <${emailUser}>`,
      to: vendor_email,
      cc: cc_email || undefined,
      bcc: 'sysadmin@iibsonline.com',
      subject: `Service Report - IIBS IT Department`,
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
          <div style="background-color: #0f172a; padding: 20px; text-align: center;">
            <h2 style="color: #fff; margin: 0;">IIBS IT Service Report</h2>
          </div>
          <div style="padding: 20px;">
            <p>Dear <strong>${vendor_name}</strong>,</p>
            <p>Thank you for providing service at IIBS. Please find the details of the service entry below, as well as an official PDF report attached for your records.</p>
            
            <div style="background-color: #f8fafc; border-left: 4px solid #3b82f6; padding: 15px; margin: 20px 0; border-radius: 4px;">
              <p style="margin: 0 0 10px 0;"><strong>Date of Service:</strong> ${new Date(service_date).toLocaleDateString('en-IN')}</p>
              <p style="margin: 0 0 10px 0;"><strong>Contact Person:</strong> ${contact_person}</p>
              <p style="margin: 0 0 10px 0;"><strong>Technician Name:</strong> ${technician_name}</p>
              <p style="margin: 0 0 10px 0;"><strong>Service Details:</strong><br/> ${service_details}</p>
            </div>
            
            <p style="margin-top: 30px; font-size: 0.9rem; color: #64748b;">
              Best Regards,<br/>
              <strong>IIBS IT Department</strong>
            </p>
          </div>
        </div>
      `,
      attachments: [
        {
          filename: `IIBS_Vendor_Report_${new Date(service_date).toISOString().split('T')[0]}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }
      ]
    };
    
    await dispatchEmail(mailOptions);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/vendor-report/:id', requireAuth, async (req, res) => {
  try {
    const updated = await VendorReport.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!updated) return res.status(404).json({ error: 'Report not found' });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/vendor-report/:id', requireAuth, async (req, res) => {
  try {
    const deleted = await VendorReport.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Report not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// =======================
// PROCUREMENT ENDPOINTS
// =======================

app.get('/api/procurement', requireAuth, async (req, res) => {
  try {
    const records = await Procurement.find().select('-replies.attachments.content').sort({ date: -1 });
    res.json(records);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/procurement/:id/pdf', requireAuth, async (req, res) => {
  try {
    const report = await Procurement.findById(req.params.id);
    if (!report) return res.status(404).json({ error: 'Record not found' });

    const doc = new PDFDocument({ margins: { top: 140, bottom: 50, left: 50, right: 50 } });
    
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=IIBS_${report.ref_id}.pdf`);
    
    doc.pipe(res);

    const imagePath = path.join(__dirname, 'letterhead.jpg');
    if (fs.existsSync(imagePath)) {
      doc.image(imagePath, 0, 0, { width: doc.page.width });
    }

    const title = report.doc_type === 'PO' ? 'PURCHASE ORDER' : 'REQUEST FOR QUOTATION';
    doc.fontSize(20).font('Helvetica-Bold').fillColor('#0f172a').text(title, { align: 'center', underline: true });
    doc.moveDown(2);
    
    doc.fontSize(12).fillColor('#333333').font('Helvetica-Bold').text('Reference No: ', { continued: true }).font('Helvetica').text(report.ref_id);
    doc.font('Helvetica-Bold').text('Date: ', { continued: true }).font('Helvetica').text(new Date(report.date).toLocaleDateString('en-IN'));
    doc.moveDown(1);
    doc.font('Helvetica-Bold').text('To: ', { continued: true }).font('Helvetica').text(report.vendor_name);
    doc.moveDown(1.5);
    
    doc.font('Helvetica-Bold').text('Item Description', 50, doc.y, { width: 250, continued: true });
    if (report.doc_type === 'PO') {
      doc.text('Qty', 300, doc.y, { width: 50, continued: true, align: 'right' });
      doc.text('Price', 350, doc.y, { width: 80, continued: true, align: 'right' });
      doc.text('Total', 430, doc.y, { width: 80, align: 'right' });
    } else {
      doc.text('Qty', 300, doc.y, { width: 50, align: 'right' });
    }
    doc.moveDown(0.5);
    
    let startY = doc.y;
    doc.moveTo(50, startY).lineTo(512, startY).stroke();
    doc.moveDown(0.5);
    
    doc.font('Helvetica');
    if (report.items && Array.isArray(report.items)) {
      report.items.forEach(item => {
        let y = doc.y;
        doc.text(item.description, 50, y, { width: 250 });
        if (report.doc_type === 'PO') {
          doc.text(item.quantity.toString(), 300, y, { width: 50, align: 'right' });
          doc.text((item.unit_price || 0).toFixed(2), 350, y, { width: 80, align: 'right' });
          doc.text((item.total || 0).toFixed(2), 430, y, { width: 80, align: 'right' });
        } else {
          doc.text(item.quantity.toString(), 300, y, { width: 50, align: 'right' });
        }
        doc.moveDown(0.5);
      });
    }
    
    doc.moveDown(1);
    if (report.doc_type === 'PO') {
      doc.font('Helvetica-Bold').text(`Total Amount: Rs ${(report.total_amount || 0).toFixed(2)}`, { align: 'right' });
      doc.moveDown(1.5);
    }
    if (report.remarks) {
      doc.text('Remarks:');
      doc.font('Helvetica').text(report.remarks);
      doc.moveDown(2);
    }
    
    doc.moveDown(4);
    doc.font('Helvetica-Bold').text('RAMESH A S', { align: 'right' });
    doc.font('Helvetica').text('IT Admin', { align: 'right' });
    
    doc.end();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/procurement', requireAuth, async (req, res) => {
  try {
    const { edit_id, doc_type, vendor_name, vendor_email, cc_email, items, remarks, skipEmail } = req.body;
    
    let isDuplicate = false;
    let procRecord = null;
    let ref_id = '';
    let total_amount = 0;

    if (items && Array.isArray(items)) {
      items.forEach(item => {
        item.total = item.quantity * item.unit_price;
        total_amount += item.total;
      });
    }

    if (edit_id) {
      procRecord = await Procurement.findByIdAndUpdate(
        edit_id,
        { doc_type, vendor_name, vendor_email, items, total_amount, remarks },
        { new: true }
      );
      if (!procRecord) throw new Error('Document not found');
      ref_id = procRecord.ref_id;
    } else {
      // Check for exact duplicate to prevent multiple RFQs/POs with same content
      const existingProcs = await Procurement.find({
        doc_type,
        vendor_email,
        vendor_name
      }).sort({ created_at: -1 }).limit(5);

      for (const ep of existingProcs) {
        const epRemarks = ep.remarks || '';
        const newRemarks = remarks || '';
        if (epRemarks === newRemarks) {
          const existingItems = ep.items || [];
          const newItems = items || [];
          if (existingItems.length === newItems.length) {
            let isSame = true;
            for (let i = 0; i < existingItems.length; i++) {
              if (existingItems[i].description !== newItems[i].description ||
                  existingItems[i].quantity !== newItems[i].quantity ||
                  existingItems[i].unit_price !== newItems[i].unit_price) {
                isSame = false;
                break;
              }
            }
            if (isSame) {
              isDuplicate = true;
              procRecord = ep;
              ref_id = ep.ref_id;
              total_amount = ep.total_amount;
              break;
            }
          }
        }
      }

      if (!isDuplicate) {
        // Generate REF_ID
        const count = await Procurement.countDocuments({ doc_type });
        ref_id = `${doc_type}-${1000 + count + 1}`;
        procRecord = new Procurement({
          doc_type, ref_id, vendor_name, vendor_email, items, total_amount, remarks
        });
        await procRecord.save();
      }
    }

    // Generate PDF
    const pdfBuffer = await new Promise((resolve, reject) => {
      try {
        const doc = new PDFDocument({ margins: { top: 140, bottom: 50, left: 50, right: 50 } });
        let buffers = [];
        doc.on('data', buffers.push.bind(buffers));
        doc.on('end', () => resolve(Buffer.concat(buffers)));

        const imagePath = path.join(__dirname, 'letterhead.jpg');
        if (fs.existsSync(imagePath)) {
          doc.image(imagePath, 0, 0, { width: doc.page.width });
        }

        const title = doc_type === 'PO' ? 'PURCHASE ORDER' : 'REQUEST FOR QUOTATION';
        doc.fontSize(20).font('Helvetica-Bold').fillColor('#0f172a').text(title, { align: 'center', underline: true });
        doc.moveDown(2);
        
        doc.fontSize(12).fillColor('#333333').font('Helvetica-Bold').text('Reference No: ', { continued: true }).font('Helvetica').text(ref_id);
        doc.font('Helvetica-Bold').text('Date: ', { continued: true }).font('Helvetica').text(new Date().toLocaleDateString('en-IN'));
        doc.moveDown(1);
        doc.font('Helvetica-Bold').text('To: ', { continued: true }).font('Helvetica').text(vendor_name);
        doc.moveDown(1.5);
        
        // Draw Items Table Header
        doc.font('Helvetica-Bold').text('Item Description', 50, doc.y, { width: 250, continued: true });
        if (doc_type === 'PO') {
          doc.text('Qty', 300, doc.y, { width: 50, continued: true, align: 'right' });
          doc.text('Price', 350, doc.y, { width: 80, continued: true, align: 'right' });
          doc.text('Total', 430, doc.y, { width: 80, align: 'right' });
        } else {
          doc.text('Qty', 300, doc.y, { width: 50, align: 'right' });
        }
        doc.moveDown(0.5);
        
        let startY = doc.y;
        doc.moveTo(50, startY).lineTo(512, startY).stroke();
        doc.moveDown(0.5);
        
        doc.font('Helvetica');
        if (items && Array.isArray(items)) {
          items.forEach(item => {
            let y = doc.y;
            doc.text(item.description, 50, y, { width: 250 });
            if (doc_type === 'PO') {
              doc.text(item.quantity.toString(), 300, y, { width: 50, align: 'right' });
              doc.text((item.unit_price || 0).toFixed(2), 350, y, { width: 80, align: 'right' });
              doc.text((item.total || 0).toFixed(2), 430, y, { width: 80, align: 'right' });
            } else {
              doc.text(item.quantity.toString(), 300, y, { width: 50, align: 'right' });
            }
            doc.moveDown(0.5);
          });
        }
        
        doc.moveDown(1);
        if (doc_type === 'PO') {
          doc.font('Helvetica-Bold').text(`Total Amount: Rs ${(total_amount || 0).toFixed(2)}`, { align: 'right' });
          doc.moveDown(1.5);
        }
        
        if (remarks) {
          doc.text('Remarks:');
          doc.font('Helvetica').text(remarks);
          doc.moveDown(2);
        }
        
        doc.moveDown(4);
        doc.font('Helvetica-Bold').text('RAMESH A S', { align: 'right' });
        doc.font('Helvetica').text('IT Admin', { align: 'right' });
        doc.end();
      } catch (err) { reject(err); }
    });

    // Send Email if not skipped
    const emailUser = process.env.EMAIL_USER || process.env.GMAIL_USER;
    const emailPass = process.env.EMAIL_PASS || process.env.GMAIL_PASS;
    let emailError = null;
    
    if (!skipEmail && emailUser && emailPass) {
      const mailOptions = {
        from: `"IIBS IT Department" <${emailUser}>`,
        to: vendor_email,
        cc: cc_email || undefined,
        bcc: 'sysadmin@iibsonline.com',
        subject: `${doc_type === 'PO' ? 'Purchase Order' : 'Request for Quotation'} from IIBS [REF: ${ref_id}]`,
        text: `Dear ${vendor_name},\n\nPlease find attached the ${doc_type === 'PO' ? 'Purchase Order' : 'Request for Quotation'} (${ref_id}) from IIBS.\nIf you have any questions or to respond, please reply directly to this email.\n\nBest Regards,\nIIBS IT Department`,
        attachments: [{
          filename: `IIBS_${ref_id}.pdf`,
          content: pdfBuffer,
          contentType: 'application/pdf'
        }]
      };
      try {
        await dispatchEmail(mailOptions);
        procRecord.status = 'Sent';
        await procRecord.save();
      } catch (err) {
        console.error("Email sending failed:", err);
        emailError = err.message;
        procRecord.status = 'Draft';
        await procRecord.save();
      }
    } else if (req.body.skipEmail) {
      procRecord.status = 'Draft';
      await procRecord.save();
    }
    
    res.json({ success: true, record: procRecord, emailError, isDuplicate });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// DELETE Procurement Document
app.delete('/api/procurement/:id', requireAuth, async (req, res) => {
  try {
    const doc = await Procurement.findByIdAndDelete(req.params.id);
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    res.json({ success: true, message: 'Document deleted successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// IMAP Sync Route
app.get('/api/procurement/sync', requireAuth, async (req, res) => {
  const emailUser = process.env.EMAIL_USER || process.env.GMAIL_USER;
  const emailPass = process.env.EMAIL_PASS || process.env.GMAIL_PASS;

  if (!emailUser || !emailPass) {
    return res.status(400).json({ error: 'IMAP credentials not configured' });
  }
  
  const { ImapFlow } = require('imapflow');
  const simpleParser = require('mailparser').simpleParser;
  
  const isGmail = emailUser.toLowerCase().includes('@gmail.com');
  const imapHost = isGmail ? 'imap.gmail.com' : 'outlook.office365.com';
  
  const client = new ImapFlow({
    host: imapHost,
    port: 993,
    secure: true,
    auth: { user: emailUser, pass: emailPass },
    logger: false
  });
  try {
    await client.connect();
    let lock = await client.getMailboxLock('INBOX');
    try {
      // Fetch unread messages
      let syncedCount = 0;
      for await (let msg of client.fetch({ seen: false }, { source: true, envelope: true })) {
        const subject = msg.envelope.subject || '';
        // Look for [REF: PO-...] or [REF: RFQ-...]
        const match = subject.match(/\[REF:\s*(PO-\d+|RFQ-\d+)\]/i);
        if (match) {
          const ref_id = match[1].toUpperCase();
          const proc = await Procurement.findOne({ ref_id });
          if (proc) {
            const parsed = await simpleParser(msg.source);
            const attachments = [];
            if (parsed.attachments && parsed.attachments.length > 0) {
              parsed.attachments.forEach(att => {
                attachments.push({
                  filename: att.filename || 'attachment',
                  contentType: att.contentType,
                  content: att.content ? att.content.toString('base64') : ''
                });
              });
            }

            proc.replies.push({
              date: msg.envelope.date,
              from: msg.envelope.from[0]?.address || 'Unknown',
              subject: subject,
              body: parsed.text || parsed.textAsHtml || 'No text content',
              attachments: attachments
            });
            proc.status = 'Replied';
            await proc.save();
            syncedCount++;
            await client.messageFlagsAdd(msg.seq, ['\\Seen']); // Mark as read
          }
        }
      }
      res.json({ success: true, synced: syncedCount });
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/procurement/:id/reply/:replyId/attachment/:attachmentIndex', requireAuth, async (req, res) => {
  try {
    const proc = await Procurement.findById(req.params.id);
    if (!proc) return res.status(404).json({ error: 'Record not found' });
    const reply = proc.replies.id(req.params.replyId);
    if (!reply) return res.status(404).json({ error: 'Reply not found' });
    const attachment = reply.attachments[req.params.attachmentIndex];
    if (!attachment || !attachment.content) return res.status(404).json({ error: 'Attachment not found' });
    
    const buffer = Buffer.from(attachment.content, 'base64');
    res.setHeader('Content-Type', attachment.contentType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${attachment.filename}"`);
    res.send(buffer);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/procurement/:id/reply', requireAuth, async (req, res) => {
  try {
    const proc = await Procurement.findById(req.params.id);
    if (!proc) return res.status(404).json({ error: 'Record not found' });
    
    const { from, subject, body } = req.body;
    proc.replies.push({
      date: new Date(),
      from: from || 'Manual Note / WhatsApp',
      subject: subject || 'Manual Note',
      body: body || '',
      attachments: []
    });
    proc.status = 'Replied';
    await proc.save();
    
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- MOBILE REGISTER ---
app.get('/api/mobiles', requireAuth, async (req, res) => {
  try {
    const mobiles = await MobileRegister.find().sort({ created_at: -1 });
    res.json(mobiles);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/mobiles', requireAuth, async (req, res) => {
  try {
    const newMobile = new MobileRegister(req.body);
    await newMobile.save();
    res.status(201).json(newMobile);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/mobiles/:id', requireAuth, async (req, res) => {
  try {
    const updated = await MobileRegister.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/mobiles/:id', requireAuth, async (req, res) => {
  try {
    await MobileRegister.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// --- BABU RAJU RAM FUEL STATION (PETROL BUNK ATTENDANCE) ---
const INITIAL_BUNK_STAFF = [
  { emp_id: 1, name: "Chandan", role: "Supervisor", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 2, name: "Nagesh Babu", role: "Supervisor", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 3, name: "Prashanth", role: "Supervisor", shiftCode: "S3", shift: "3rd Shift (Night)", time: "20:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 4, name: "Srinivas KV", role: "Cashier", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 5, name: "Venkatesh C", role: "Cashier", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 6, name: "Sandeep M", role: "Cashier", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 7, name: "Santhosh M", role: "Cashier", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 8, name: "Gangaraju", role: "Cashier", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 9, name: "Narasimha murthy A", role: "Cashier", shiftCode: "S1", shift: "1st Shift (Morning)", time: "06:00 - 14:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 10, name: "Nikil", role: "Cashier", shiftCode: "S2", shift: "2nd Shift (Afternoon)", time: "14:00 - 20:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 11, name: "Abjith Kumar", role: "Cashier", shiftCode: "S2", shift: "2nd Shift (Afternoon)", time: "14:00 - 20:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 12, name: "Anandha", role: "Cashier", shiftCode: "S2", shift: "2nd Shift (Afternoon)", time: "14:00 - 20:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 13, name: "Gangadharappa", role: "Cashier", shiftCode: "S2", shift: "2nd Shift (Afternoon)", time: "14:00 - 20:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 14, name: "Sridhar", role: "Cashier", shiftCode: "S2", shift: "2nd Shift (Afternoon)", time: "14:00 - 20:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 15, name: "Muthyalappa", role: "Cashier", shiftCode: "S2", shift: "2nd Shift (Afternoon)", time: "14:00 - 20:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 16, name: "Sanjeet Kumar", role: "Cashier", shiftCode: "S3", shift: "3rd Shift (Night)", time: "20:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 17, name: "Narasimha murthy", role: "Cashier", shiftCode: "S3", shift: "3rd Shift (Night)", time: "20:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 18, name: "Venkatesh B", role: "Cashier", shiftCode: "S3", shift: "3rd Shift (Night)", time: "20:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 19, name: "Sandeep K", role: "Cashier", shiftCode: "S3", shift: "3rd Shift (Night)", time: "20:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 20, name: "Kiran", role: "Cashier", shiftCode: "S3", shift: "3rd Shift (Night)", time: "20:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 21, name: "Gouramma", role: "Housekeeper", shiftCode: "SUPP", shift: "12H Day Shift", time: "06:00 - 18:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 22, name: "Gayathri", role: "Housekeeper", shiftCode: "SUPP", shift: "12H Day Shift", time: "06:00 - 18:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 23, name: "Mota Narasimhappa", role: "Housekeeper", shiftCode: "SUPP", shift: "12H Night Shift", time: "18:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 24, name: "Ramesh Chand Ram", role: "Air Boy", shiftCode: "SUPP", shift: "12H Day Shift", time: "06:00 - 18:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 25, name: "Basgeeth", role: "Air Boy", shiftCode: "SUPP", shift: "12H Night Shift", time: "18:00 - 06:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" },
  { emp_id: 26, name: "Vikas", role: "Marshal", shiftCode: "SUPP", shift: "12H Day Shift", time: "06:00 - 18:00", in: "--:--", out: "--:--", hours: "--", status: "Scheduled" }
];

app.get('/api/bunk-staff', requireAuth, async (req, res) => {
  try {
    let count = await BunkStaff.countDocuments();
    if (count === 0) {
      // Auto seed initial roster to MongoDB Atlas
      await BunkStaff.insertMany(INITIAL_BUNK_STAFF);
    }
    const staff = await BunkStaff.find().sort({ emp_id: 1, created_at: 1 });
    res.json(staff);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/bunk-staff', requireAuth, async (req, res) => {
  try {
    let emp_id = req.body.emp_id;
    if (!emp_id) {
      const highest = await BunkStaff.findOne().sort({ emp_id: -1 });
      emp_id = highest && highest.emp_id ? highest.emp_id + 1 : 1;
    }
    const newStaff = new BunkStaff({
      ...req.body,
      emp_id
    });
    await newStaff.save();
    res.status(201).json(newStaff);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.put('/api/bunk-staff/:id', requireAuth, async (req, res) => {
  try {
    const updated = await BunkStaff.findByIdAndUpdate(req.params.id, req.body, { new: true });
    res.json(updated);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/bunk-staff/rotate-all', requireAuth, async (req, res) => {
  try {
    const staffMembers = await BunkStaff.find();
    for (const s of staffMembers) {
      if (s.shiftCode === 'S1') {
        s.shiftCode = 'S2';
        s.shift = '2nd Shift (Afternoon)';
        s.time = '14:00 - 20:00';
      } else if (s.shiftCode === 'S2') {
        s.shiftCode = 'S3';
        s.shift = '3rd Shift (Night)';
        s.time = '20:00 - 06:00';
      } else if (s.shiftCode === 'S3') {
        s.shiftCode = 'S1';
        s.shift = '1st Shift (Morning)';
        s.time = '06:00 - 14:00';
      } else if (s.shiftCode === 'SUPP') {
        if (s.shift.includes('Day')) {
          s.shift = '12H Night Shift';
          s.time = '18:00 - 06:00';
        } else {
          s.shift = '12H Day Shift';
          s.time = '06:00 - 18:00';
        }
      }
      await s.save();
    }
    const updatedAll = await BunkStaff.find().sort({ emp_id: 1, created_at: 1 });
    res.json(updatedAll);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.delete('/api/bunk-staff/:id', requireAuth, async (req, res) => {
  try {
    await BunkStaff.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== QUOTATION APIS ====================
const quotationHelper = require('./quotation_helper');

// Read directly from Excel file (Mangala It, GDS Techno Service, etc.)
app.get('/api/quotations/read-excel', requireAuth, async (req, res) => {
  try {
    const data = quotationHelper.parseQuotationExcel();
    res.json({ success: true, count: data.length, sheets: data });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Sync from Excel to Quotation collection
app.post('/api/quotations/sync-excel', requireAuth, async (req, res) => {
  try {
    const excelSheets = quotationHelper.parseQuotationExcel();
    const synced = [];
    for (const sheet of excelSheets) {
      let doc = await Quotation.findOne({ sheet_name: sheet.sheetName });
      if (!doc) {
        doc = new Quotation({
          sheet_name: sheet.sheetName,
          vendor_name: sheet.vendorName,
          vendor_address: sheet.vendorAddress,
          quote_date: sheet.quoteDate,
          client_name: sheet.clientName,
          client_address: sheet.clientAddress,
          items: sheet.items,
          total_amount: sheet.totalAmount,
          amount_in_words: sheet.amountInWords,
          delivery_terms: sheet.deliveryTerms,
          terms: sheet.terms,
          source: 'excel'
        });
        await doc.save();
      } else {
        doc.vendor_name = sheet.vendorName;
        doc.vendor_address = sheet.vendorAddress;
        doc.quote_date = sheet.quoteDate;
        doc.items = sheet.items;
        doc.total_amount = sheet.totalAmount;
        doc.amount_in_words = sheet.amountInWords;
        doc.delivery_terms = sheet.deliveryTerms;
        doc.terms = sheet.terms;
        await doc.save();
      }
      synced.push(doc);
    }
    res.json({ success: true, count: synced.length, quotations: synced });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// List all quotations (from DB or fallback to Excel)
app.get('/api/quotations', requireAuth, async (req, res) => {
  try {
    let list = await Quotation.find().sort({ created_at: -1 });
    if (list.length === 0) {
      // Auto initial sync from excel
      try {
        const excelSheets = quotationHelper.parseQuotationExcel();
        for (const sheet of excelSheets) {
          const doc = new Quotation({
            sheet_name: sheet.sheetName,
            vendor_name: sheet.vendorName,
            vendor_address: sheet.vendorAddress,
            quote_date: sheet.quoteDate,
            client_name: sheet.clientName,
            client_address: sheet.clientAddress,
            items: sheet.items,
            total_amount: sheet.totalAmount,
            amount_in_words: sheet.amountInWords,
            delivery_terms: sheet.deliveryTerms,
            terms: sheet.terms,
            source: 'excel'
          });
          await doc.save();
        }
        list = await Quotation.find().sort({ created_at: -1 });
      } catch (err) {
        console.warn('Initial excel quotation sync fallback:', err.message);
      }
    }
    res.json(list);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Create new quotation (in same format) and optionally append to Excel
app.post('/api/quotations', requireAuth, async (req, res) => {
  try {
    const {
      edit_id,
      vendor_name,
      vendor_address,
      quote_date,
      client_name,
      client_address,
      items,
      delivery_terms,
      terms,
      save_to_excel
    } = req.body;

    if (!vendor_name) {
      return res.status(400).json({ error: 'Vendor name is required' });
    }

    let calculatedItems = [];
    let grandTotal = 0;

    if (Array.isArray(items)) {
      calculatedItems = items.map((it, idx) => {
        const qty = Number(it.quantity || 1);
        const rate = Number(it.rate || 0);
        const total = Number(it.total !== undefined ? it.total : (qty * rate));
        const gstRate = Number(it.gst_percent !== undefined ? it.gst_percent : 18);
        const gst = Number(it.gst !== undefined ? it.gst : Math.round((total * gstRate) / 100));
        const amount = Number(it.amount !== undefined ? it.amount : (total + gst));
        grandTotal += amount;
        return {
          slNo: idx + 1,
          product: it.product || '',
          description: it.description || '',
          hsn: it.hsn || '',
          quantity: qty,
          rate: rate,
          total: total,
          gst: gst,
          amount: amount
        };
      });
    }

    const amountInWords = quotationHelper.numberToWordsINR(grandTotal);

    let savedQuotation;
    if (edit_id) {
      savedQuotation = await Quotation.findByIdAndUpdate(
        edit_id,
        {
          sheet_name: req.body.sheet_name || vendor_name,
          vendor_name,
          vendor_address: vendor_address || '',
          quote_date: quote_date || new Date().toLocaleDateString('en-GB'),
          client_name: client_name || 'International Institute of Business Studies',
          client_address: client_address || 'Bangalore',
          items: calculatedItems,
          total_amount: grandTotal,
          amount_in_words: amountInWords,
          delivery_terms: delivery_terms || 'Delivery: within 7 working days',
          terms: terms || ['Taxes: All Inclusive', 'Payment: 100% as Advance']
        },
        { new: true }
      );
    } else {
      savedQuotation = new Quotation({
        sheet_name: req.body.sheet_name || vendor_name,
        vendor_name,
        vendor_address: vendor_address || '',
        quote_date: quote_date || new Date().toLocaleDateString('en-GB'),
        client_name: client_name || 'International Institute of Business Studies',
        client_address: client_address || 'Bangalore',
        items: calculatedItems,
        total_amount: grandTotal,
        amount_in_words: amountInWords,
        delivery_terms: delivery_terms || 'Delivery: within 7 working days',
        terms: terms || ['Taxes: All Inclusive', 'Payment: 100% as Advance'],
        source: 'created'
      });
      await savedQuotation.save();
    }

    let appendedSheetName = null;
    if (save_to_excel) {
      try {
        appendedSheetName = quotationHelper.appendQuotationToExcel({
          vendorName: savedQuotation.vendor_name,
          vendorAddress: savedQuotation.vendor_address,
          quoteDate: savedQuotation.quote_date,
          clientName: savedQuotation.client_name,
          clientAddress: savedQuotation.client_address,
          items: savedQuotation.items,
          totalAmount: savedQuotation.total_amount,
          amountInWords: savedQuotation.amount_in_words,
          deliveryTerms: savedQuotation.delivery_terms,
          terms: savedQuotation.terms
        });
        savedQuotation.sheet_name = appendedSheetName;
        await savedQuotation.save();
      } catch (ex) {
        console.warn('Could not append quotation to excel file:', ex.message);
      }
    }

    res.status(200).json({ success: true, quotation: savedQuotation, appendedSheet: appendedSheetName });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Generate quotation PDF
app.get('/api/quotations/:id/pdf', requireAuth, async (req, res) => {
  try {
    const q = await Quotation.findById(req.params.id);
    if (!q) return res.status(404).json({ error: 'Quotation not found' });

    quotationHelper.generateQuotationPDF({
      vendorName: q.vendor_name,
      vendorAddress: q.vendor_address,
      quoteDate: q.quote_date,
      clientName: q.client_name,
      clientAddress: q.client_address,
      items: q.items,
      totalAmount: q.total_amount,
      amountInWords: q.amount_in_words,
      deliveryTerms: q.delivery_terms,
      terms: q.terms
    }, res);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Delete quotation
app.delete('/api/quotations/:id', requireAuth, async (req, res) => {
  try {
    await Quotation.findByIdAndDelete(req.params.id);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});



// Serve static files (HTML, CSS, JS, images)
app.use(express.static(__dirname));

// Start server
app.listen(port, () => {
  console.log('IIBS Backend running on port ' + port);
});

module.exports = app;
