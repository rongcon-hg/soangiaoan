const pool = require('../config/database');

// --- Sổ đầu bài (Schedules) ---

exports.getScheduleByProjectId = async (req, res) => {
    const projectId = req.params.projectId;

    try {
        const result = await pool.query(`SELECT * FROM schedules WHERE project_id = $1`, [projectId]);
        const row = result.rows[0];
        if (!row) return res.json(null);

        try {
            row.schedule_data = typeof row.schedule_data === 'string' ? JSON.parse(row.schedule_data) : row.schedule_data;
        } catch (e) {}
        res.json(row);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

exports.saveSchedule = async (req, res) => {
    const projectId = req.params.projectId;
    const { schedule_data } = req.body;
    const scheduleStr = JSON.stringify(schedule_data);

    try {
        // Atomic upsert (requires unique index on schedules.project_id)
        const result = await pool.query(
            `INSERT INTO schedules (project_id, schedule_data, updated_at)
             VALUES ($1, $2, CURRENT_TIMESTAMP)
             ON CONFLICT (project_id)
             DO UPDATE SET schedule_data = EXCLUDED.schedule_data, updated_at = CURRENT_TIMESTAMP
             RETURNING (xmax = 0) AS inserted`,
            [projectId, scheduleStr]
        );
        const inserted = result.rows[0]?.inserted;
        res.status(inserted ? 201 : 200).json({
            message: inserted ? 'Schedule saved successfully' : 'Schedule updated successfully'
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

// --- Giáo án (Lessons) ---

exports.getLessonByTT = async (req, res) => {
    const projectId = req.params.projectId;
    const scheduleTT = req.params.tt;

    try {
        const result = await pool.query(
            `SELECT * FROM lessons WHERE project_id = $1 AND schedule_tt = $2`,
            [projectId, scheduleTT]
        );
        res.json(result.rows[0] || null);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

exports.getExportData = async (req, res) => {
    const projectId = req.params.projectId;
    try {
        const [projRes, lessonsRes, schedRes] = await Promise.all([
            pool.query(
                `SELECT p.*, u.full_name, u.department
                 FROM projects p
                 JOIN users u ON p.user_id = u.id
                 WHERE p.id = $1`,
                [projectId]
            ),
            pool.query(
                `SELECT schedule_tt, lesson_data
                 FROM lessons
                 WHERE project_id = $1 AND lesson_data IS NOT NULL AND lesson_data != ''
                 ORDER BY schedule_tt ASC`,
                [projectId]
            ),
            pool.query(
                `SELECT schedule_data FROM schedules WHERE project_id = $1`,
                [projectId]
            )
        ]);

        if (projRes.rows.length === 0) return res.status(404).json({ error: 'Project not found' });

        let bookType = "LÝ THUYẾT";
        if (schedRes.rows.length > 0 && schedRes.rows[0].schedule_data) {
            try {
                const schedArr = typeof schedRes.rows[0].schedule_data === 'string'
                    ? JSON.parse(schedRes.rows[0].schedule_data)
                    : schedRes.rows[0].schedule_data;
                let totalLt = 0, totalTh = 0, totalKt = 0;
                if (Array.isArray(schedArr)) {
                    for (const session of schedArr) {
                        let lt = 0, th = 0, kt = 0;
                        if (session.overrideCounts) {
                            lt = Number(session.overrideCounts.LT) || Number(session.overrideCounts.lt) || 0;
                            th = Number(session.overrideCounts.TH) || Number(session.overrideCounts.th) || 0;
                            kt = Number(session.overrideCounts.KT) || Number(session.overrideCounts.kt) || 0;
                        } else if (Array.isArray(session.units)) {
                            for (const u of session.units) {
                                if (u.type === 'LT') lt++;
                                else if (u.type === 'TH') th++;
                                else if (u.type === 'KT') kt++;
                            }
                        } else {
                            lt = Number(session.lt) || Number(session.LT) || 0;
                            th = Number(session.th) || Number(session.TH) || 0;
                            kt = Number(session.kt) || Number(session.KT) || 0;
                        }
                        totalLt += lt;
                        totalTh += th;
                        totalKt += kt;
                    }
                    if (totalLt > 0 && (totalTh > 0 || totalKt > 0)) bookType = "TÍCH HỢP";
                    else if (totalLt === 0 && (totalTh > 0 || totalKt > 0)) bookType = "THỰC HÀNH";
                    else bookType = "LÝ THUYẾT";
                }
            } catch (e) {}
        }

        res.json({
            project: projRes.rows[0],
            lessons: lessonsRes.rows,
            bookType
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

exports.getAllLessonsByProject = async (req, res) => {
    const projectId = req.params.projectId;
    try {
        const result = await pool.query(
            `SELECT schedule_tt, updated_at, status FROM lessons WHERE project_id = $1 ORDER BY schedule_tt ASC`,
            [projectId]
        );
        res.json(result.rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};

exports.saveLesson = async (req, res) => {
    const projectId = req.params.projectId;
    const scheduleTT = req.params.tt;
    const { lesson_data } = req.body;
    const lessonStr = typeof lesson_data === 'string' ? lesson_data : JSON.stringify(lesson_data);

    try {
        // Atomic upsert using existing UNIQUE(project_id, schedule_tt) constraint
        const result = await pool.query(
            `INSERT INTO lessons (project_id, schedule_tt, lesson_data, updated_at)
             VALUES ($1, $2, $3, CURRENT_TIMESTAMP)
             ON CONFLICT (project_id, schedule_tt)
             DO UPDATE SET lesson_data = EXCLUDED.lesson_data, updated_at = CURRENT_TIMESTAMP
             RETURNING (xmax = 0) AS inserted`,
            [projectId, scheduleTT, lessonStr]
        );
        const inserted = result.rows[0]?.inserted;
        res.status(inserted ? 201 : 200).json({
            message: inserted ? 'Lesson saved successfully' : 'Lesson updated successfully'
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
};
