const express = require('express');
const router = express.Router();
const pool = require('../config/database');
const authenticateToken = require('../middlewares/auth');

const requireAdmin = (req, res, next) => {
    if (req.user.role !== 'Admin' && req.user.role !== 'admin' && !req.user.is_admin) {
        return res.status(403).json({ error: 'Forbidden. Admin only.' });
    }
    next();
};

// Lấy cấu hình giá & ngân hàng
router.get('/settings', async (req, res) => {
    try {
        const result = await pool.query("SELECT value FROM system_settings WHERE key = 'billing_config'");
        if (result.rows.length > 0) {
            res.json(result.rows[0].value);
        } else {
            res.json({
                bank_bin: '970436',
                bank_account: '',
                bank_name: '',
                packages: [
                    { id: '90d', name: 'Gói 90 Ngày (3 Tháng)', days: 90, price: 49000, desc: 'Thử nghiệm ngắn hạn' },
                    { id: '180d', name: 'Gói 180 Ngày (6 Tháng)', days: 180, price: 99000, desc: 'Gói 1 học kỳ' },
                    { id: '365d', name: 'Gói 365 Ngày (1 Năm)', days: 365, price: 199000, desc: 'Gói trọn vẹn 1 năm học' },
                    { id: 'lifetime', name: 'Gói Vĩnh Viễn (Lifetime)', days: 99999, price: 699000, desc: 'Trọn đời, cập nhật miễn phí' }
                ]
            });
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Admin lưu cấu hình
router.put('/settings', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const config = req.body;
        await pool.query(
            "INSERT INTO system_settings (key, value) VALUES ('billing_config', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = CURRENT_TIMESTAMP",
            [config]
        );
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// User tạo yêu cầu gia hạn (status INIT - chỉ hiển thị cho Admin sau khi xác nhận CK)
router.post('/request', authenticateToken, async (req, res) => {
    try {
        const { package_name, package_days, amount } = req.body;

        // Retry once on rare transfer_code collision (23505)
        for (let attempt = 0; attempt < 3; attempt++) {
            const transfer_code = 'GADT' + Math.floor(100000 + Math.random() * 900000);
            try {
                const insertResult = await pool.query(
                    "INSERT INTO upgrade_requests (user_id, package_name, package_days, amount, transfer_code, status) VALUES ($1, $2, $3, $4, $5, 'INIT') RETURNING id",
                    [req.user.id, package_name, package_days, amount, transfer_code]
                );
                return res.json({ success: true, transfer_code, request_id: insertResult.rows[0].id });
            } catch (e) {
                if (e.code === '23505' && attempt < 2) continue;
                throw e;
            }
        }
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// User xác nhận đã chuyển khoản
router.put('/request/:id/confirm', authenticateToken, async (req, res) => {
    try {
        const requestId = req.params.id;
        const result = await pool.query(
            "UPDATE upgrade_requests SET status = 'PENDING', updated_at = CURRENT_TIMESTAMP WHERE id = $1 AND user_id = $2 AND status = 'INIT' RETURNING *",
            [requestId, req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({ error: 'Không tìm thấy yêu cầu hợp lệ' });
        }

        const request = result.rows[0];

        // Notify Admins (fixed: users table has role column, no is_admin column)
        try {
            const userLabel = req.user.email || req.user.username || 'Một người dùng';
            const msg = `Có yêu cầu nâng cấp mới từ ${userLabel} (Mã: ${request.transfer_code || '#' + request.id} - Gói: ${request.package_name}).`;
            await pool.query(
                `INSERT INTO notifications (user_id, message, type, link)
                 SELECT id, $1, 'info', '/settings#upgrade'
                 FROM users
                 WHERE role IN ('admin', 'Admin')`,
                [msg]
            );
        } catch (e) {
            console.error('Failed to notify admins:', e.message);
        }

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Đếm số đơn hàng chờ duyệt (Dành cho Admin)
router.get('/pending-count', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query("SELECT COUNT(*)::int AS count FROM upgrade_requests WHERE status = 'PENDING'");
        res.json({ count: result.rows[0].count });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Admin lấy danh sách yêu cầu
router.get('/requests', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT r.*, u.username, u.full_name, u.email
            FROM upgrade_requests r
            JOIN users u ON r.user_id = u.id
            WHERE r.status != 'INIT'
            ORDER BY r.created_at DESC
        `);
        res.json(result.rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Admin duyệt / từ chối (transaction + atomic status check prevents double-approval race)
router.put('/requests/:id', authenticateToken, requireAdmin, async (req, res) => {
    const requestId = req.params.id;
    const { status, reason } = req.body;
    if (!['APPROVED', 'REJECTED'].includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
    }

    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        const updRes = await client.query(
            `UPDATE upgrade_requests
             SET status = $1, rejection_reason = $2, updated_at = CURRENT_TIMESTAMP
             WHERE id = $3 AND status = 'PENDING'
             RETURNING *`,
            [status, reason || null, requestId]
        );

        if (updRes.rows.length === 0) {
            const exists = await client.query("SELECT status FROM upgrade_requests WHERE id = $1", [requestId]);
            await client.query('ROLLBACK');
            if (exists.rows.length === 0) return res.status(404).json({ error: 'Request not found' });
            return res.status(400).json({ error: 'Request already processed' });
        }

        const request = updRes.rows[0];

        if (status === 'APPROVED') {
            const userResult = await client.query("SELECT expires_at FROM users WHERE id = $1 FOR UPDATE", [request.user_id]);
            const user = userResult.rows[0];

            if (user) {
                if (request.package_days >= 99999) {
                    await client.query("UPDATE users SET expires_at = '2099-12-31 23:59:59' WHERE id = $1", [request.user_id]);
                } else {
                    let currentExpires = user.expires_at ? new Date(user.expires_at) : new Date();
                    if (currentExpires < new Date()) currentExpires = new Date();
                    currentExpires.setDate(currentExpires.getDate() + Number(request.package_days || 0));
                    await client.query("UPDATE users SET expires_at = $1 WHERE id = $2", [currentExpires, request.user_id]);
                }
            }

            await client.query(
                "INSERT INTO notifications (user_id, message, type) VALUES ($1, $2, 'success')",
                [
                    request.user_id,
                    `Yêu cầu nâng cấp "${request.package_name}" (Mã: ${request.transfer_code || '#' + request.id}) của bạn đã được duyệt thành công! Hạn sử dụng đã được cộng thêm.`
                ]
            );
        } else if (status === 'REJECTED') {
            const rejectMsg = `Yêu cầu nâng cấp "${request.package_name}" (Mã: ${request.transfer_code || '#' + request.id}) của bạn đã bị từ chối.${reason ? ' Lý do: ' + reason : ''}`;
            await client.query(
                "INSERT INTO notifications (user_id, message, type) VALUES ($1, $2, 'error')",
                [request.user_id, rejectMsg]
            );
        }

        await client.query('COMMIT');
        res.json({ success: true });
    } catch (err) {
        await client.query('ROLLBACK');
        res.status(500).json({ error: err.message });
    } finally {
        client.release();
    }
});

// Admin xoá yêu cầu
router.delete('/requests/:id', authenticateToken, requireAdmin, async (req, res) => {
    try {
        await pool.query("DELETE FROM upgrade_requests WHERE id = $1", [req.params.id]);
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

module.exports = router;
