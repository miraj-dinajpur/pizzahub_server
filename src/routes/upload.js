import express from "express";
import multer from "multer";

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (req, file, cb) => {
    if (["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.mimetype)) cb(null, true);
    else cb(new Error("Only JPG, PNG, WebP or GIF images are allowed"));
  },
});

// POST /api/upload/image — server-side ImgBB proxy (API key never reaches the browser)
router.post("/image", upload.single("image"), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, message: "Image file is required" });
    const key = process.env.IMGBB_API_KEY;
    if (!key) return res.status(503).json({ success: false, message: "Image hosting is not configured (IMGBB_API_KEY missing)" });
    const form = new FormData();
    form.append("image", new Blob([req.file.buffer], { type: req.file.mimetype }), req.file.originalname);
    const r = await fetch(`https://api.imgbb.com/1/upload?key=${key}`, { method: "POST", body: form });
    const data = await r.json();
    if (!r.ok || !data.success) throw new Error(data?.error?.message || "ImgBB upload failed");
    res.json({ success: true, url: data.data.url, displayUrl: data.data.display_url });
  } catch (e) {
    res.status(400).json({ success: false, message: e.message });
  }
});

export default router;
