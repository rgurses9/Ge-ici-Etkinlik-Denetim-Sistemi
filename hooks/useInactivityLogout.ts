import { useEffect, useRef } from 'react';

/**
 * Hareketsizlik nedeniyle otomatik çıkış süresi (milisaniye).
 * Varsayılan: 30 dakika (1.800.000 ms).
 * Test etmek için bu değeri kolayca küçültebilirsiniz (ör. 10 saniye için: 10 * 1000).
 */
export const INACTIVITY_TIMEOUT_MS = 30 * 60 * 1000;

export const LAST_ACTIVITY_STORAGE_KEY = 'geds_last_activity';
export const SESSION_STORAGE_KEY = 'geds_session';
export const AUTO_LOGOUT_NOTICE_KEY = 'geds_auto_logout_notice';

export const AUTO_LOGOUT_MESSAGE =
  '30 dakika boyunca işlem yapmadığınız için güvenliğiniz amacıyla oturumunuz sonlandırıldı.';

const ACTIVITY_EVENTS: Array<keyof WindowEventMap> = [
  'mousemove',
  'mousedown',
  'click',
  'keydown',
  'scroll',
  'touchstart',
];

const readLastActivity = (): number | null => {
  try {
    const raw = localStorage.getItem(LAST_ACTIVITY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

export const writeLastActivity = (timestamp: number = Date.now()): void => {
  try {
    localStorage.setItem(LAST_ACTIVITY_STORAGE_KEY, String(timestamp));
  } catch {
    // localStorage erişilemiyorsa sessizce geç
  }
};

export const isInactivityExpired = (timeoutMs: number = INACTIVITY_TIMEOUT_MS): boolean => {
  const lastActivity = readLastActivity();
  if (lastActivity === null) return false;
  return Date.now() - lastActivity >= timeoutMs;
};

interface UseInactivityLogoutOptions {
  isAuthenticated: boolean;
  onAutoLogout: () => void;
  onExternalLogout?: () => void;
  timeoutMs?: number;
}

/**
 * Kullanıcı aktivitesini takip eder, son aktivite zamanını localStorage üzerinde tutarak
 * çoklu sekme ve arka plan / uyku senaryolarında hareketsizlik süresini doğru hesaplar.
 */
export const useInactivityLogout = ({
  isAuthenticated,
  onAutoLogout,
  onExternalLogout,
  timeoutMs = INACTIVITY_TIMEOUT_MS,
}: UseInactivityLogoutOptions): void => {
  const onAutoLogoutRef = useRef(onAutoLogout);
  const onExternalLogoutRef = useRef(onExternalLogout);

  useEffect(() => {
    onAutoLogoutRef.current = onAutoLogout;
  }, [onAutoLogout]);

  useEffect(() => {
    onExternalLogoutRef.current = onExternalLogout;
  }, [onExternalLogout]);

  useEffect(() => {
    if (!isAuthenticated) return;

    let isLoggedOut = false;
    let timeoutId: number | null = null;
    let intervalId: number | null = null;
    let lastRecordedAt = 0;

    // Performans için event throttle süresi (en fazla saniyede 1 yazma; kısa test sürelerine uyumlu)
    const throttleMs = Math.min(1000, Math.max(200, Math.floor(timeoutMs / 5)));
    // Arka plan / uyku sonrası zaman kaymasına karşı periyodik kontrol aralığı
    const checkIntervalMs = Math.min(15000, Math.max(500, Math.floor(timeoutMs / 4)));

    const clearTimers = () => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };

    const triggerAutoLogout = () => {
      if (isLoggedOut) return;
      isLoggedOut = true;
      clearTimers();
      onAutoLogoutRef.current();
    };

    const triggerExternalLogout = () => {
      if (isLoggedOut) return;
      isLoggedOut = true;
      clearTimers();
      onExternalLogoutRef.current?.();
    };

    const scheduleTimeout = (delayMs: number) => {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
      }
      timeoutId = window.setTimeout(() => {
        checkExpirationAndSchedule();
      }, Math.max(0, delayMs));
    };

    const checkExpirationAndSchedule = (): boolean => {
      if (isLoggedOut) return true;

      let lastActivity = readLastActivity();
      const now = Date.now();

      if (lastActivity === null) {
        lastActivity = now;
        lastRecordedAt = now;
        writeLastActivity(now);
      }

      const elapsed = now - lastActivity;
      if (elapsed >= timeoutMs) {
        triggerAutoLogout();
        return true;
      }

      scheduleTimeout(timeoutMs - elapsed);
      return false;
    };

    // Oturum zaten süresi dolmuşsa dinleyici kurmadan hemen çıkış yap
    if (checkExpirationAndSchedule()) {
      return;
    }

    const handleActivity = () => {
      if (isLoggedOut) return;

      const now = Date.now();
      // Cihaz uykudan uyandığında veya arka plandan dönüldüğünde önce süre aşımını kontrol et
      const storedLastActivity = readLastActivity();
      if (storedLastActivity !== null && now - storedLastActivity >= timeoutMs) {
        triggerAutoLogout();
        return;
      }

      if (now - lastRecordedAt < throttleMs) {
        return;
      }

      lastRecordedAt = now;
      writeLastActivity(now);
      scheduleTimeout(timeoutMs);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkExpirationAndSchedule();
      }
    };

    const handleFocus = () => {
      checkExpirationAndSchedule();
    };

    const handleStorageChange = (event: StorageEvent) => {
      if (isLoggedOut) return;

      if (event.key === LAST_ACTIVITY_STORAGE_KEY && event.newValue) {
        const parsed = Number(event.newValue);
        if (Number.isFinite(parsed)) {
          lastRecordedAt = parsed;
          checkExpirationAndSchedule();
        }
        return;
      }

      if (event.key === AUTO_LOGOUT_NOTICE_KEY && event.newValue) {
        triggerAutoLogout();
        return;
      }

      if (event.key === SESSION_STORAGE_KEY && event.newValue === null) {
        try {
          if (localStorage.getItem(AUTO_LOGOUT_NOTICE_KEY)) {
            triggerAutoLogout();
          } else {
            triggerExternalLogout();
          }
        } catch {
          triggerExternalLogout();
        }
      }
    };

    ACTIVITY_EVENTS.forEach((eventName) => {
      window.addEventListener(eventName, handleActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleFocus);
    window.addEventListener('storage', handleStorageChange);

    intervalId = window.setInterval(() => {
      checkExpirationAndSchedule();
    }, checkIntervalMs);

    return () => {
      clearTimers();
      ACTIVITY_EVENTS.forEach((eventName) => {
        window.removeEventListener(eventName, handleActivity);
      });
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, [isAuthenticated, timeoutMs]);
};
