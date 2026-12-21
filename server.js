const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const compression = require('compression');
const rateLimit = require('express-rate-limit');
const path = require('path');
const jwt = require('jsonwebtoken');
require('dotenv').config();

const pool = require('./config/database');

const app = express();
app.set('trust proxy', 1);
const port = process.env.PORT || 3000;

app.use(helmet({ contentSecurityPolicy: false }));
// On VPS, Nginx handles gzip compression in C (lower Node.js CPU overhead)
if (process.env.VERCEL) {
    app.use(compression());
}
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '7d', etag: true }));

// Thiết lập View Engine
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Health check (checks DB too when ?deep=1)
app.get('/api/health', async (req, res) => {
    if (req.query.deep === '1') {
        try {
            await pool.query('SELECT 1');
            return res.json({ status: 'ok', db: 'ok' });
        } catch (err) {
            return res.status(503).json({ status: 'error', db: err.message });
        }
    }
    res.json({ status: 'ok' });
});

// Rate limiter for auth endpoints
const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    message: 'Quá nhiều yêu cầu từ IP này, vui lòng thử lại sau.'
});
app.use('/api/auth', authLimiter);

// API routes
app.use('/api/auth', require('./routes/auth'));
app.use('/api/projects', require('./routes/projects'));
app.use('/api/drive', require('./routes/drive'));
app.use('/api/lessons', require('./routes/lessons'));
app.use('/api/users', require('./routes/users'));
app.use('/api/approvals', require('./routes/approvals'));
app.use('/api/departments', require('./routes/departments'));
app.use('/api/library', require('./routes/library'));
app.use('/api/dashboard', require('./routes/dashboard'));
app.use('/api/audit', require('./routes/audit'));
app.use('/api/billing', require('./routes/billing'));

// Disable aggressive caching for HTML views so updates deploy immediately
const cacheView = (req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    next();
};

function renderSettings(req, res) {
    let isAdmin = false;
    try {
        const cookieHeader = req.headers.cookie;
        if (cookieHeader) {
            const tokenMatch = cookieHeader.match(/token=([^;]+)/);
            if (tokenMatch) {
                const decoded = jwt.verify(tokenMatch[1], process.env.JWT_SECRET || 'secret_key');
                if (decoded && ((decoded.role === 'admin' || decoded.role === 'Admin') || decoded.is_admin)) {
                    isAdmin = true;
                }
            }
        }
    } catch (err) {}

    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.render('settings', { isAdmin });
}

// Page routes
app.get('/login', cacheView, (req, res) => res.render('login'));
app.get('/dashboard', cacheView, (req, res) => res.render('dashboard'));
app.get('/profile', cacheView, (req, res) => res.render('profile'));
app.get('/settings', renderSettings);
app.get('/users', cacheView, (req, res) => res.render('users'));
app.get('/approvals', cacheView, (req, res) => res.render('approvals'));
app.get('/departments', cacheView, (req, res) => res.render('departments'));
app.get('/audit', cacheView, (req, res) => res.render('audit'));
app.get('/library', cacheView, (req, res) => res.render('library'));
app.get('/app', cacheView, (req, res) => res.render('app'));
app.get('/export', cacheView, (req, res) => res.render('export'));
app.get('/', cacheView, (req, res) => res.render('index'));

// Fallback route (API returns JSON 404, pages render index)
app.use((req, res) => {
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'API endpoint not found' });
    }
    res.render('index');
});

// Global error handler
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ message: 'Internal Server Error', error: err.message });
});

if (!process.env.VERCEL) {
    require('./utils/cron')();
    const server = app.listen(port, () => {
        console.log(`Server is running at http://localhost:${port}`);
    });
    // Match Nginx keepalive timeouts to prevent sporadic 502 errors
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;

    // Graceful shutdown
    const shutdown = (signal) => {
        console.log(`Received ${signal}, shutting down gracefully...`);
        server.close(async () => {
            try {
                await pool.end();
                console.log('PostgreSQL pool closed.');
            } catch (e) {
                console.error('Error closing pool:', e.message);
            }
            process.exit(0);
        });
        setTimeout(() => process.exit(1), 10000).unref();
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));
}

module.exports = app;
