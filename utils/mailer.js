const ejs = require('ejs');
const path = require('path');
const pool = require('../config/database');

// Cached pooled SMTP transporter to avoid opening new TLS handshakes on every email
let cachedTransporter = null;
let cachedConfigKey = '';

async function getSmtpConfig() {
    const adminQuery = `SELECT settings FROM users WHERE role = 'Admin' LIMIT 1`;
    const res = await pool.query(adminQuery);
    const settings = res.rows[0]?.settings || {};

    if (!settings.smtp_host || !settings.smtp_user || !settings.smtp_pass) {
        throw new Error('SMTP chưa được cấu hình bởi Admin');
    }

    const port = parseInt(settings.smtp_port, 10) || 465;
    return {
        host: settings.smtp_host,
        port,
        secure: port === 465,
        auth: {
            user: settings.smtp_user,
            pass: settings.smtp_pass
        },
        senderName: settings.smtp_name || 'Hệ thống Giáo án'
    };
}

function getTransporter(config) {
    const key = `${config.host}:${config.port}:${config.auth.user}:${config.auth.pass}`;
    if (!cachedTransporter || cachedConfigKey !== key) {
        const nodemailer = require('nodemailer');
        if (cachedTransporter && typeof cachedTransporter.close === 'function') {
            cachedTransporter.close();
        }
        cachedTransporter = nodemailer.createTransport({
            pool: true,
            maxConnections: 3,
            maxMessages: 100,
            host: config.host,
            port: config.port,
            secure: config.secure,
            auth: config.auth
        });
        cachedConfigKey = key;
    }
    return cachedTransporter;
}

// Hàm gửi email chung
exports.sendMail = async (to, subject, templateName, templateData) => {
    try {
        const config = await getSmtpConfig();
        const transporter = getTransporter(config);

        const templatePath = path.join(__dirname, '..', 'views', 'emails', `${templateName}.ejs`);
        const htmlContent = await ejs.renderFile(templatePath, templateData);

        const mailOptions = {
            from: `"${config.senderName}" <${config.auth.user}>`,
            to,
            subject,
            html: htmlContent
        };

        const info = await transporter.sendMail(mailOptions);
        console.log('Email sent: %s', info.messageId);
        return info;
    } catch (error) {
        console.error('Error sending email:', error);
        throw error;
    }
};
