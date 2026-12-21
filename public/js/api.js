
function initActivityTracker() {
    const lastActive = localStorage.getItem('last_active_time');
    if (lastActive) {
        const elapsed = Date.now() - parseInt(lastActive, 10);
        if (elapsed > 30 * 60 * 1000) {
            localStorage.removeItem('token'); document.cookie = 'token=; path=/; max-age=0';
            localStorage.removeItem('last_active_time');
            if (window.location.pathname !== '/login' && window.location.pathname !== '/register') {
                window.location.href = '/login';
                return;
            }
        }
    }
    
    // Update immediately
    localStorage.setItem('last_active_time', Date.now());
    
    // Heartbeat every 30s only when tab is visible to reduce idle writes/CPU
    setInterval(() => {
        if (!document.hidden) {
            localStorage.setItem('last_active_time', Date.now());
        }
    }, 30000);
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && localStorage.getItem('token')) {
            localStorage.setItem('last_active_time', Date.now());
        }
    });
}
initActivityTracker();

const API_URL = '/api';
let currentUser = null;

window.customConfirm = async function(msg) {
    if(typeof Swal === 'undefined') return window.confirm(msg);
    const result = await Swal.fire({
        text: msg,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#16469d',
        cancelButtonColor: '#d33',
        confirmButtonText: 'Đồng ý',
        cancelButtonText: 'Hủy'
    });
    return result.isConfirmed;
};

function showAlert(msg, type = 'error') {
    const box = document.getElementById('alert-box');
    if(!box) return alert(msg);
    box.textContent = msg;
    box.className = 'alert-' + type;
    box.style.display = 'block';
    setTimeout(() => box.style.display = 'none', 3000);
}

function getHeaders() {
    return {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${localStorage.getItem('token')}`
    };
}

async function checkAuth(redirectIfNotAuth = true) {
    const token = localStorage.getItem('token');
    if (!token) {
        if (redirectIfNotAuth) window.location.href = '/login';
        return null;
    }
    
    try {
        const res = await fetch(API_URL + '/auth/me', { headers: getHeaders() });
        if (!res.ok) throw new Error();
        
        const data = await res.json();
        currentUser = data.user;
        
        if (currentUser) {
            if (currentUser.signature) {
                localStorage.setItem('giaoan_user_signature', currentUser.signature);
            } else {
                localStorage.removeItem('giaoan_user_signature');
            }
            localStorage.setItem('giaoan_user_name', currentUser.full_name || currentUser.username || '');
            
            const activeGeminiKey = currentUser.gemini_api_key || currentUser.admin_gemini_api_key || '';
            if (activeGeminiKey) {
                localStorage.setItem('giaoan_gemini_key', activeGeminiKey);
            } else {
                localStorage.removeItem('giaoan_gemini_key');
            }
        }

        // Cập nhật thông tin UI nếu có
        const displayName = currentUser.full_name || currentUser.username;
        const nameEl = document.getElementById('topbar-username');
        if(nameEl) nameEl.textContent = displayName;

        const sidebarNameEl = document.getElementById('sidebar-user-fullname');
        if(sidebarNameEl) sidebarNameEl.textContent = displayName;

        const avatarEl = document.getElementById('sidebar-user-avatar');
        if(avatarEl && currentUser.avatar) {
            avatarEl.src = currentUser.avatar;
            avatarEl.onerror = function() {
                this.onerror = null;
                this.src = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23cbd5e1'%3E%3Cpath d='M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 3c1.66 0 3 1.34 3 3s-1.34 3-3 3-3-1.34-3-3 1.34-3 3-3zm0 14.2c-2.5 0-4.71-1.28-6-3.22.03-1.99 4-3.08 6-3.08 1.99 0 5.97 1.09 6 3.08-1.29 1.94-3.5 3.22-6 3.22z'/%3E%3C/svg%3E";
            };
        }

        // Hiện menu Phê duyệt Giáo án cho Quản lý & Admin
        if(currentUser.role === 'Admin' || currentUser.role === 'Manager') {
            const approvalsTab = document.getElementById('nav-approvals');
            if(approvalsTab) approvalsTab.style.display = 'flex';
        }

        // Hiện tab admin
        if(currentUser.role === 'Admin') {
            const adminTab = document.getElementById('nav-users');
            if(adminTab) adminTab.style.display = 'flex';
            const deptTab = document.getElementById('nav-departments');
            if(deptTab) deptTab.style.display = 'flex';
            const auditTab = document.getElementById('nav-audit');
            if(auditTab) auditTab.style.display = 'flex';
        }

        // Kiểm tra hết hạn sử dụng (User)
        if(currentUser && currentUser.is_expired && typeof showExpiredWarningBanner === 'function') {
            showExpiredWarningBanner(currentUser);
        }

        if (typeof updateExpiryUI === 'function') { updateExpiryUI(currentUser); }
        if (typeof loadNotifications === 'function') { loadNotifications(); }

        return currentUser;
    } catch (err) {
        localStorage.removeItem('token'); document.cookie = 'token=; path=/; max-age=0';
        if (redirectIfNotAuth) window.location.href = '/login';
        return null;
    }
}

function logout() {
    localStorage.removeItem('token'); document.cookie = 'token=; path=/; max-age=0';
    window.location.href = '/login';
}
