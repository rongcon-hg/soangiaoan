const pool = require("../config/database");

exports.getStats = async (req, res) => {
    const userId = req.user.id;
    const userRole = req.user.role;

    try {
        // Run core user queries in parallel without pulling large program_data JSON blobs into Node memory
        const [projectsRes, lessonsRes, userRes] = await Promise.all([
            pool.query(
                `SELECT
                    p.id,
                    p.name,
                    p.course_code,
                    p.total_hours,
                    p.system_type,
                    p.class_name,
                    p.created_at,
                    EXISTS (
                        SELECT 1 FROM schedules s
                        WHERE s.project_id = p.id
                          AND s.schedule_data IS NOT NULL
                          AND s.schedule_data NOT IN ('', 'null', '[]')
                    ) AS has_schedule_row,
                    (
                        p.program_data IS NOT NULL
                        AND p.program_data LIKE '%"generatedSchedule":[%'
                        AND p.program_data NOT LIKE '%"generatedSchedule":[]%'
                    ) AS has_program_schedule,
                    COALESCE((
                        SELECT COUNT(l.id)::int
                        FROM lessons l
                        WHERE l.project_id = p.id
                          AND l.lesson_data IS NOT NULL
                          AND l.lesson_data != ''
                    ), 0) AS saved_lessons_count
                 FROM projects p
                 WHERE p.user_id = $1
                 ORDER BY p.created_at DESC`,
                [userId]
            ),
            pool.query(
                `SELECT COUNT(l.id)::int AS total_lessons
                 FROM lessons l
                 JOIN projects p ON l.project_id = p.id
                 WHERE p.user_id = $1
                   AND l.lesson_data IS NOT NULL
                   AND l.lesson_data != ''`,
                [userId]
            ),
            pool.query(
                `SELECT username, full_name, role, gemini_api_key, signature, signature_filename, department, department_id, expires_at, tokens_used
                 FROM users
                 WHERE id = $1`,
                [userId]
            )
        ]);

        const projects = projectsRes.rows;
        const user = userRes.rows[0] || {};
        const totalProjects = projects.length;
        const totalLessons = lessonsRes.rows[0]?.total_lessons || 0;

        let totalHours = 0;
        let cdCount = 0;
        let tcCount = 0;
        let cdHours = 0;
        let tcHours = 0;
        let totalSchedules = 0;

        for (const p of projects) {
            const h = parseInt(p.total_hours, 10) || 0;
            totalHours += h;
            if (p.system_type === "Cao đẳng") {
                cdCount++;
                cdHours += h;
            } else {
                tcCount++;
                tcHours += h;
            }
            if (p.has_schedule_row || p.has_program_schedule) {
                totalSchedules++;
            }
        }

        // Admin / Manager system-wide stats executed in parallel
        let systemStats = null;
        if (userRole === "Admin" || userRole === "Manager") {
            const isDeptScoped = userRole === "Manager" && user.department_id;
            const topContributorsQuery = isDeptScoped
                ? pool.query(`
                    SELECT u.full_name, u.username, d.name AS department_name, COUNT(l.id)::int AS approved_count
                    FROM lessons l
                    JOIN projects p ON l.project_id = p.id
                    JOIN users u ON p.user_id = u.id
                    LEFT JOIN departments d ON u.department_id = d.id
                    WHERE l.status = 'APPROVED' AND u.department_id = $1
                    GROUP BY u.id, d.name
                    ORDER BY approved_count DESC
                    LIMIT 5
                `, [user.department_id])
                : pool.query(`
                    SELECT u.full_name, u.username, d.name AS department_name, COUNT(l.id)::int AS approved_count
                    FROM lessons l
                    JOIN projects p ON l.project_id = p.id
                    JOIN users u ON p.user_id = u.id
                    LEFT JOIN departments d ON u.department_id = d.id
                    WHERE l.status = 'APPROVED'
                    GROUP BY u.id, d.name
                    ORDER BY approved_count DESC
                    LIMIT 5
                `);

            const [totalsRes, monthlyStatsRes, statusCountsRes, topContributorsRes] = await Promise.all([
                pool.query(`
                    SELECT
                        (SELECT COUNT(*)::int FROM users) AS total_users,
                        (SELECT COUNT(*)::int FROM projects) AS total_projects,
                        (SELECT COUNT(*)::int FROM schedules) AS total_schedules,
                        (SELECT COUNT(*)::int FROM lessons) AS total_lessons
                `),
                pool.query(`
                    SELECT TO_CHAR(created_at, 'YYYY-MM') AS month, COUNT(*)::int AS count
                    FROM projects
                    WHERE created_at >= CURRENT_DATE - INTERVAL '5 months'
                    GROUP BY month
                    ORDER BY month ASC
                `),
                pool.query(`
                    SELECT status, COUNT(*)::int AS count
                    FROM lessons
                    WHERE lesson_data IS NOT NULL AND lesson_data != ''
                    GROUP BY status
                `),
                topContributorsQuery
            ]);

            const statusCounts = { DRAFT: 0, PENDING: 0, APPROVED: 0, REJECTED: 0 };
            for (const r of statusCountsRes.rows) {
                statusCounts[r.status || 'DRAFT'] = r.count;
            }

            const totals = totalsRes.rows[0] || {};
            systemStats = {
                monthlyStats: {
                    labels: monthlyStatsRes.rows.map(r => r.month),
                    data: monthlyStatsRes.rows.map(r => r.count)
                },
                statusCounts,
                topContributors: topContributorsRes.rows,
                totalUsers: totals.total_users || 0,
                totalProjects: totals.total_projects || 0,
                totalSchedules: totals.total_schedules || 0,
                totalLessons: totals.total_lessons || 0
            };
        }

        const topProjectsByHours = [...projects]
            .sort((a, b) => (parseInt(b.total_hours, 10) || 0) - (parseInt(a.total_hours, 10) || 0))
            .slice(0, 7)
            .map(p => ({
                name: p.name,
                course_code: p.course_code || "",
                total_hours: parseInt(p.total_hours, 10) || 0,
                class_name: p.class_name || ""
            }));

        const recentProjects = projects.slice(0, 5).map(p => ({
            id: p.id,
            name: p.name,
            course_code: p.course_code || "",
            total_hours: p.total_hours || 0,
            system_type: p.system_type || "Trung cấp",
            class_name: p.class_name || "",
            hasSchedule: Boolean(p.has_schedule_row || p.has_program_schedule),
            savedLessonsCount: p.saved_lessons_count || 0
        }));

        res.json({
            user: {
                username: user.username,
                full_name: user.full_name || user.username,
                department: user.department || "Chưa cập nhật",
                role: user.role,
                hasGeminiKey: Boolean(user.gemini_api_key && user.gemini_api_key.trim()),
                hasSignature: Boolean(user.signature),
                expires_at: user.expires_at,
                tokens_used: parseInt(user.tokens_used, 10) || 0
            },
            adminStats: systemStats,
            stats: {
                totalProjects,
                totalHours,
                totalSchedules,
                totalLessons,
                cdCount,
                tcCount,
                cdHours,
                tcHours
            },
            charts: {
                topProjectsByHours,
                systemDistribution: {
                    labels: ["Cao đẳng", "Trung cấp"],
                    counts: [cdCount, tcCount],
                    hours: [cdHours, tcHours]
                }
            },
            recentProjects,
            systemStats
        });
    } catch (error) {
        console.error("Error in getDashboardStats:", error);
        res.status(500).json({ error: error.message });
    }
};
