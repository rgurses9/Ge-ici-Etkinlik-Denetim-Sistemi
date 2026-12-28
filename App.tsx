import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useUsers, useAddUser, useUpdateUser, useDeleteUser, usePassiveEvents } from './hooks/useFirestoreQueries';
import {
  useInactivityLogout,
  INACTIVITY_TIMEOUT_MS,
  LAST_ACTIVITY_STORAGE_KEY,
  AUTO_LOGOUT_NOTICE_KEY,
  AUTO_LOGOUT_MESSAGE,
  writeLastActivity,
  isInactivityExpired
} from './hooks/useInactivityLogout';
import Login from './components/Login';
import AdminDashboard from './components/AdminDashboard';
import AuditScreen from './components/AuditScreen';
import { User, Event, ScanEntry, SessionState, Citizen } from './types';
import { INITIAL_USERS, INITIAL_EVENTS } from './constants';
import { db } from './firebase';
import {
  collection,
  onSnapshot,
  doc,
  setDoc,
  updateDoc,
  deleteDoc,
  deleteField,
  query,
  orderBy,
  writeBatch,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  where,
  increment,
  limit
} from 'firebase/firestore';

// Yardımcı: Önce Firestore IndexedDB cache'inden oku, başarısız olursa sunucudan çek
const getDocsCacheFirst = async (q: any) => {
  try {
    const cached = await getDocsFromCache(q);
    if (!cached.empty) {
      console.log(`📦 Cache'den okundu (${cached.size} doküman)`);
      return cached;
    }
  } catch (e) {
    // Cache boş veya hata — sunucudan çek
  }
  console.log('🌐 Sunucudan çekiliyor...');
  return getDocs(q);
};

const APP_VERSION = '1.0.2'; // Sürümü güncelleyerek tüm kullanıcılarda otomatik önbellek temizliği ve güncelleme tetikleyebilirsiniz

// Etkinlik bitiş saatinden itibaren bu süre içinde kapatılmazsa otomatik sonlandırılır (3 saat)
const AUTO_CLOSE_AFTER_END_MS = 3 * 60 * 60 * 1000;

const CONCURRENT_LOGIN_MESSAGE =
  'Hesabınızla başka bir cihazdan giriş yapıldığı için bu cihazdaki oturumunuz sonlandırıldı.';

const generateSessionId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
};

const App: React.FC = () => {
  // --- Global State (önce tanımlanmalı) ---
  const [session, setSession] = useState<SessionState>(() => {
    // Sürüm Kontrolü (Otomatik Güncelleme Mekanizması)
    const storedVersion = localStorage.getItem('geds_app_version');
    if (storedVersion !== APP_VERSION) {
      console.warn(`Yeni sürüm tespit edildi! (${storedVersion} -> ${APP_VERSION}). Önbellekler temizleniyor...`);
      localStorage.removeItem('geds_events_cache');
      localStorage.removeItem('geds_passive_events_cache_all');
      localStorage.removeItem('geds_scanned_entries_cache');
      localStorage.removeItem('geds_worker_db_v3_compressed');
      localStorage.removeItem('geds_worker_db_time_v3');
      localStorage.setItem('geds_app_version', APP_VERSION);

      // Cache'leri temizledikten sonra yeni verilerle başlatmak üzere sayfayı yeniliyoruz
      if (typeof window !== 'undefined' && storedVersion !== null) {
        window.location.reload();
      }
    }

    // Check localStorage for existing session
    const savedSession = localStorage.getItem('geds_session');
    if (savedSession) {
      try {
        const parsedSession: SessionState = JSON.parse(savedSession);
        if (parsedSession.isAuthenticated && isInactivityExpired(INACTIVITY_TIMEOUT_MS)) {
          localStorage.removeItem('geds_session');
          localStorage.removeItem('geds_active_event_id');
          localStorage.removeItem('geds_active_company_name');
          localStorage.removeItem(LAST_ACTIVITY_STORAGE_KEY);
          localStorage.setItem(AUTO_LOGOUT_NOTICE_KEY, AUTO_LOGOUT_MESSAGE);
          return {
            isAuthenticated: false,
            currentUser: null,
          };
        }
        return parsedSession;
      } catch (e) {
        console.error('Failed to parse session from localStorage', e);
      }
    }
    return {
      isAuthenticated: false,
      currentUser: null,
    };
  });

  const [logoutNotice, setLogoutNotice] = useState<string | null>(() => {
    try {
      return localStorage.getItem(AUTO_LOGOUT_NOTICE_KEY);
    } catch {
      return null;
    }
  });

  // --- TanStack Query ---
  const queryClient = useQueryClient();

  // Users - TanStack Query ile yönetiliyor (24 saat cache)
  const { data: users = [], isLoading: isUsersLoading, refetch: refetchUsers } = useUsers();
  const addUserMutation = useAddUser();
  const updateUserMutation = useUpdateUser();
  const deleteUserMutation = useDeleteUser();

  // Passive Events - TanStack Query ile yönetiliyor (2 saat cache)
  // Sadece authenticated kullanıcılar için aktif
  const { data: passiveEvents = [], refetch: refetchPassiveEvents } = usePassiveEvents(!!session.isAuthenticated);

  const [events, setEvents] = useState<Event[]>([]);
  const [scannedEntries, setScannedEntries] = useState<Record<string, ScanEntry[]>>({});

  // Ref to access latest events without triggering re-renders in effects
  const eventsRef = useRef<Event[]>(events);
  useEffect(() => { eventsRef.current = events; }, [events]);

  // Flag to track if scanned entries have been loaded from cache already
  const scannedEntriesCacheLoaded = useRef(false);

  // Per-event fetch timestamp tracker: eventId -> last fetch time (ms)
  // If data was fetched within SCAN_CACHE_TTL, skip Firestore read
  const eventFetchTimestamps = useRef<Record<string, number>>({});
  const SCAN_CACHE_TTL = 2 * 60 * 60 * 1000; // 2 saat

  // Theme State
  const [isDarkMode, setIsDarkMode] = useState(() => {
    if (typeof window !== 'undefined') {
      return localStorage.getItem('geds_theme') === 'dark';
    }
    return false;
  });

  // Gerçek zamanlı tarayıcı internet bağlantısı takibi (0 Firestore okuma/yazma)
  const [isOnline, setIsOnline] = useState<boolean>(() => {
    return typeof navigator !== 'undefined' ? navigator.onLine : true;
  });

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Apply Theme
  useEffect(() => {
    if (isDarkMode) {
      document.documentElement.classList.add('dark');
      localStorage.setItem('geds_theme', 'dark');
    } else {
      document.documentElement.classList.remove('dark');
      localStorage.setItem('geds_theme', 'light');
    }
  }, [isDarkMode]);

  const toggleTheme = () => setIsDarkMode(!isDarkMode);

  // Audit State
  const [activeEventId, setActiveEventId] = useState<string | null>(() => {
    return localStorage.getItem('geds_active_event_id');
  });
  const [activeCompanyName, setActiveCompanyName] = useState<string | null>(() => {
    return localStorage.getItem('geds_active_company_name');
  });
  const activeEventCache = useRef<Event | null>(null);

  // Persist activeEventId changes
  useEffect(() => {
    if (activeEventId) {
      localStorage.setItem('geds_active_event_id', activeEventId);
    } else {
      localStorage.removeItem('geds_active_event_id');
    }
    if (activeCompanyName) {
      localStorage.setItem('geds_active_company_name', activeCompanyName);
    } else {
      localStorage.removeItem('geds_active_company_name');
    }
  }, [activeEventId, activeCompanyName]);

  // --- Firestore Subscriptions ---

  // Refresh users function (TanStack Query ile)
  const loadUsersFromFirebase = async (forceRefresh = false) => {
    console.log('🔄 Refreshing users from Firebase (force)...');
    try {
      await refetchUsers();
      console.log(`✅ Users refreshed`);
    } catch (error: any) {
      console.error("❌ Error refreshing users:", error);
      throw error;
    }
  };

  // 2. Events Loading — Real-time listener SADECE ACTIVE events için (passiveEvents değişiminde yeniden açılmaz)
  const activeEventsRef = useRef<Event[]>([]);
  const passiveEventsRef = useRef<Event[]>(passiveEvents);
  const hasFreshActiveEventsRef = useRef(false);

  const mergeEvents = useCallback((activeList: Event[], passiveList: Event[]) => {
    const map = new Map<string, Event>();
    passiveList.forEach(e => map.set(e.id, e));
    activeList.forEach(e => map.set(e.id, e));
    return Array.from(map.values()).sort((a, b) =>
      new Date(a.startDate).getTime() - new Date(b.startDate).getTime()
    );
  }, []);

  useEffect(() => {
    passiveEventsRef.current = passiveEvents;
    if (!session.isAuthenticated) return;
    if (activeEventsRef.current.length === 0 && passiveEvents.length === 0) return;

    const allEvents = mergeEvents(activeEventsRef.current, passiveEvents);
    setEvents(allEvents);
    localStorage.setItem('geds_events_cache', JSON.stringify(allEvents));
  }, [session.isAuthenticated, passiveEvents, mergeEvents]);

  useEffect(() => {
    if (!session.isAuthenticated) return;

    // Cache'den anında göster (tüm events)
    const cachedEvents = localStorage.getItem('geds_events_cache');
    if (cachedEvents) {
      try {
        const parsed: Event[] = JSON.parse(cachedEvents);
        activeEventsRef.current = parsed.filter(e => e.status === 'ACTIVE');
        setEvents(parsed);
      } catch (e) { /* silent */ }
    }

    // Real-time listener: SADECE ACTIVE events (oturum boyunca tek bağlantı)
    console.log('📡 Events real-time listener başlatılıyor (sadece ACTIVE)...');
    const q = query(
      collection(db, 'events'),
      where('status', '==', 'ACTIVE'),
      orderBy('startDate', 'asc')
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const activeEvents: Event[] = snapshot.docs.map(doc => doc.data() as Event);
      activeEventsRef.current = activeEvents;
      if (!snapshot.metadata.fromCache) {
        hasFreshActiveEventsRef.current = true;
      }

      const allEvents = mergeEvents(activeEvents, passiveEventsRef.current);
      setEvents(allEvents);
      localStorage.setItem('geds_events_cache', JSON.stringify(allEvents));
      console.log(`✅ Events güncellendi (real-time): ${activeEvents.length} active, ${passiveEventsRef.current.length} passive`);
    }, (error) => {
      console.error('Events listener error:', error);
    });

    return () => {
      console.log('🔌 Events listener kapatıldı.');
      hasFreshActiveEventsRef.current = false;
      unsubscribe();
    };
  }, [session.isAuthenticated, mergeEvents]);

  // Auto-sync events to cache (ensures optimistic updates persist across page refreshes)
  useEffect(() => {
    if (events.length > 0) {
      localStorage.setItem('geds_events_cache', JSON.stringify(events));
    }
  }, [events]);

  // 2.5. Pasif verilerin otomatik yüklenmesi KALDIRILDI — okuma sayısını düşürmek için.
  // Pasif veriler artık sadece kullanıcı "Yenile" butonuna bastığında (refreshPassiveData) yüklenecek.
  // Bu değişiklik admin girişinde binlerce gereksiz Firestore okumasını engeller.

  // Conflict Check (Firestore + Local)
  const checkCitizenshipConflict = async (tc: string, ignoreEventId: string): Promise<string | null> => {
    try {
      // 1. ŞU ANKİ ETKİNLİK İÇİN MÜKERRER KONTROLÜ (Firestore'dan kesin kontrol)
      const duplicateQuery = query(
        collection(db, 'scanned_entries'),
        where('eventId', '==', ignoreEventId),
        where('citizen.tc', '==', tc),
        limit(1)
      );
      const duplicateSnap = await getDocs(duplicateQuery);
      if (!duplicateSnap.empty) {
        const dupEntry = duplicateSnap.docs[0].data() as ScanEntry;
        if (dupEntry.companyName && activeCompanyName && dupEntry.companyName !== activeCompanyName) {
          return `MÜKERRER! ${tc} TC kimlik numaralı şahıs ${dupEntry.companyName} şirketinde kayda alındı.`;
        } else {
          return `MÜKERRER KAYIT! Bu kişi zaten bu etkinliğe eklendi. (Kaydeden: ${dupEntry.recordedBy || 'Bilinmiyor'})`;
        }
      }

      let otherScans: ScanEntry[] = [];

      // ONLY check local state — no Firestore query at all
      Object.keys(scannedEntries).forEach(eid => {
        if (eid === ignoreEventId) return;
        const entry = scannedEntries[eid]?.find(s => s.citizen.tc === tc);
        if (entry) otherScans.push(entry);
      });

      if (otherScans.length === 0) return null;

      const currentEvent = events.find(e => e.id === ignoreEventId);
      if (!currentEvent) return null;

      const currentStart = new Date(currentEvent.startDate).getTime();
      const currentEnd = new Date(currentEvent.endDate).getTime();

      for (const scan of otherScans) {
        const otherEvent = events.find(e => e.id === scan.eventId);
        if (!otherEvent) continue;

        const otherStart = new Date(otherEvent.startDate).getTime();
        const otherEnd = new Date(otherEvent.endDate).getTime();

        if (currentStart < otherEnd && currentEnd > otherStart) {
          return `⚠️ ÇAKIŞMA!\n${tc} TC kimlik numaralı şahıs "${otherEvent.name}" etkinliğinde zaten kayıtlıdır.\nKaydeden: ${scan.recordedBy || 'Bilinmiyor'}\nBu kişiyi tekrar kayıt edemezsiniz. Lütfen oradaki denetlemeci ile iletişime geçiniz.`;
        }
      }

      return null;
    } catch (e) {
      console.error("Conflict check error:", e);
      return null;
    }
  };

  // 3. Optimized Scanned Entries Subscription with Caching
  // A. Load Cache (Run once on auth)
  useEffect(() => {
    if (!session.isAuthenticated) return;
    if (scannedEntriesCacheLoaded.current) return; // Prevent duplicate load

    const cachedEntriesStr = localStorage.getItem('geds_scanned_entries_cache');
    if (cachedEntriesStr) {
      try {
        const cachedEntries = JSON.parse(cachedEntriesStr) as Record<string, ScanEntry[]>;
        if (Object.keys(cachedEntries).length > 0) {
          setScannedEntries(prev => ({ ...prev, ...cachedEntries }));
          console.log(`✅ Loaded cached entries for ${Object.keys(cachedEntries).length} events(Active & Passive)`);
        }
      } catch (e) {
        console.warn('Failed to parse scanned entries cache', e);
      }
    }
    scannedEntriesCacheLoaded.current = true;
  }, [session.isAuthenticated]);

  // B. Scanned Entries (Load current event + overlapping events) - OPTIMIZED
  // CRITICAL: 'events' is NOT in the dependency array to avoid re-fetching on every scan.
  // We use eventsRef.current to access events without causing re-triggers.
  useEffect(() => {
    if (!session.isAuthenticated) {
      setScannedEntries({});
      scannedEntriesCacheLoaded.current = false;
      return;
    }

    if (!activeEventId) {
      // DASHBOARD MODE: No listener needed
      return;
    }

    // AUDIT MODE: Real-time listener ONLY for active event
    const setupListener = async () => {
      try {
        // 1. Cache'den anında göster
        const cachedEntriesStr = localStorage.getItem('geds_scanned_entries_cache');
        if (cachedEntriesStr) {
          const cached = JSON.parse(cachedEntriesStr);
          if (cached[activeEventId]) {
            setScannedEntries(prev => ({ ...prev, [activeEventId]: cached[activeEventId] }));
          }
        }

        // 2. Overlapping events'leri bul (sadece conflict check için)
        const currentEvents = eventsRef.current;
        const currentEvent = currentEvents.find(e => e.id === activeEventId);
        if (!currentEvent) return () => { };

        const currentStart = new Date(currentEvent.startDate).getTime();
        const currentEnd = new Date(currentEvent.endDate).getTime();

        const overlappingEventIds = currentEvents
          .filter(e => {
            if (e.id === activeEventId) return false; // Aktif event hariç
            const eStart = new Date(e.startDate).getTime();
            const eEnd = new Date(e.endDate).getTime();
            return currentStart < eEnd && currentEnd > eStart;
          })
          .map(e => e.id);

        // 3. Overlapping events için cache-first yükleme (real-time değil)
        if (overlappingEventIds.length > 0) {
          console.log(`📦 Loading ${overlappingEventIds.length} overlapping events from cache/Firestore (one-time)...`);

          for (const eventId of overlappingEventIds) {
            // Önce cache'den dene
            if (cachedEntriesStr) {
              const cached = JSON.parse(cachedEntriesStr);
              if (cached[eventId]) {
                setScannedEntries(prev => ({ ...prev, [eventId]: cached[eventId] }));
                continue; // Cache'de varsa Firestore'a gitme
              }
            }

            // Cache'de yoksa Firestore'dan bir kez çek (real-time değil)
            const q = query(
              collection(db, 'scanned_entries'),
              where('eventId', '==', eventId),
              orderBy('serverTimestamp', 'desc'),
              limit(200) // Overlapping events için yeterli (conflict check)
            );

            const snapshot = await getDocs(q); // One-time read, NOT real-time
            const entries = snapshot.docs.map(d => d.data() as ScanEntry);

            setScannedEntries(prev => ({ ...prev, [eventId]: entries }));

            // Cache'e kaydet
            try {
              const cache = localStorage.getItem('geds_scanned_entries_cache');
              const newCache = cache ? JSON.parse(cache) : {};
              newCache[eventId] = entries;
              localStorage.setItem('geds_scanned_entries_cache', JSON.stringify(newCache));
            } catch (e) { }
          }
        }

        // 4. SADECE ACTIVE EVENT için real-time listener (OPTIMIZED)
        console.log(`📡 Setting up real-time listener for ACTIVE event only...`);

        const qConstraints: any[] = [
          where('eventId', '==', activeEventId),
          limit(200) // OPTIMIZED: orderBy kaldırıldı (serverTimestamp eksik ghost kayıtları göstermek için). Sıralama React tarafında yapılacak.
        ];

        if (activeCompanyName) {
          qConstraints.splice(1, 0, where('companyName', '==', activeCompanyName));
        }

        const q = query(
          collection(db, 'scanned_entries'),
          ...qConstraints
        );

        const unsubscribe = onSnapshot(q, (snapshot) => {
          // OPTIMIZED: Process only changes, not entire dataset
          snapshot.docChanges().forEach((change) => {
            const entry = change.doc.data() as ScanEntry;

            if (change.type === 'added') {
              // DUPLICATE PREVENTION: Check if entry already exists in local state
              // This prevents double-counting when optimistic update is followed by Firestore listener
              setScannedEntries(prev => {
                const existingList = prev[activeEventId] || [];
                const alreadyExists = existingList.some(e => e.id === entry.id);

                if (alreadyExists) {
                  console.log(`⚠️ Duplicate prevented: ${entry.id} already in local state`);
                  return prev; // Don't add duplicate
                }

                return {
                  ...prev,
                  [activeEventId]: [entry, ...existingList].slice(0, 200)
                };
              });
            } else if (change.type === 'modified') {
              setScannedEntries(prev => ({
                ...prev,
                [activeEventId]: (prev[activeEventId] || []).map(e =>
                  e.id === entry.id ? entry : e
                )
              }));
            } else if (change.type === 'removed') {
              setScannedEntries(prev => ({
                ...prev,
                [activeEventId]: (prev[activeEventId] || []).filter(e => e.id !== entry.id)
              }));
            }
          });

          console.log(`✅ Active scans updated: ${snapshot.docChanges().length} changes`);

          // Update cache
          try {
            const cache = localStorage.getItem('geds_scanned_entries_cache');
            const newCache = cache ? JSON.parse(cache) : {};
            newCache[activeEventId] = snapshot.docs.map(d => d.data() as ScanEntry);
            localStorage.setItem('geds_scanned_entries_cache', JSON.stringify(newCache));
          } catch (e) { }
        }, (error) => {
          console.error(`Listener error (${activeEventId}):`, error);
        });

        // Cleanup
        return () => {
          console.log('🔌 Listener closed.');
          unsubscribe();
        };

      } catch (e) {
        console.error("Error setting up scan entries listener", e);
        return () => { };
      }
    };

    const cleanupPromise = setupListener();
    return () => {
      cleanupPromise.then(cleanup => cleanup && cleanup());
    };
  }, [session.isAuthenticated, activeEventId, activeCompanyName]);

  // Auto-sync scanned entries to cache
  useEffect(() => {
    if (Object.keys(scannedEntries).length > 0) {
      try {
        const currentCacheStr = localStorage.getItem('geds_scanned_entries_cache');
        let cache = currentCacheStr ? JSON.parse(currentCacheStr) : {};
        Object.assign(cache, scannedEntries);
        localStorage.setItem('geds_scanned_entries_cache', JSON.stringify(cache));
      } catch (e) { /* silent */ }
    }
  }, [scannedEntries]);

  // --- Handlers ---

  const clearLogoutNotice = useCallback(() => {
    setLogoutNotice(null);
    try {
      localStorage.removeItem(AUTO_LOGOUT_NOTICE_KEY);
    } catch {
      // silent
    }
  }, []);

  const pendingSessionWriteRef = useRef<Promise<void> | null>(null);

  const handleLogin = (user: User) => {
    const sessionId = generateSessionId();
    const newSession: SessionState = {
      isAuthenticated: true,
      currentUser: user,
      sessionId,
    };

    // Oturum kimliğini arka planda Firestore'a yaz — giriş ekranını bekletme (anında giriş)
    pendingSessionWriteRef.current = setDoc(doc(db, 'user_sessions', user.id), {
      activeSessionId: sessionId,
      updatedAt: Date.now(),
    }).catch((e) => {
      console.error('Error updating activeSessionId on login:', e);
    });

    clearLogoutNotice();
    writeLastActivity(Date.now());
    setSession(newSession);
    localStorage.setItem('geds_session', JSON.stringify(newSession));
  };

  const handleLogout = useCallback(() => {
    setSession({
      isAuthenticated: false,
      currentUser: null,
    });
    setActiveEventId(null);
    setActiveCompanyName(null);
    localStorage.removeItem('geds_session');
    localStorage.removeItem('geds_active_event_id');
    localStorage.removeItem('geds_active_company_name');
    localStorage.removeItem(LAST_ACTIVITY_STORAGE_KEY);
  }, []);

  const handleForcedLogout = useCallback((message: string) => {
    handleLogout();
    try {
      localStorage.setItem(AUTO_LOGOUT_NOTICE_KEY, message);
    } catch {
      // silent
    }
    setLogoutNotice(message);
  }, [handleLogout]);

  const handleAutoLogout = useCallback(() => {
    handleForcedLogout(AUTO_LOGOUT_MESSAGE);
  }, [handleForcedLogout]);

  const handleExternalLogout = useCallback(() => {
    handleLogout();
    try {
      const notice = localStorage.getItem(AUTO_LOGOUT_NOTICE_KEY);
      if (notice) setLogoutNotice(notice);
    } catch {
      // silent
    }
  }, [handleLogout]);

  // Tek Cihaz / Eş Zamanlı Oturum Kontrolü:
  // Ayrı `user_sessions/{userId}` dokümanını dinler; dakikalık `lastActive` yazmaları gereksiz okuma üretmez.
  useEffect(() => {
    if (!session.isAuthenticated || !session.currentUser) return;

    const userId = session.currentUser.id;
    const sessionRef = doc(db, 'user_sessions', userId);

    // Eski sürümde açılmış oturumlarda sessionId yoksa oluşturup kaydet
    if (!session.sessionId) {
      const migratedSessionId = generateSessionId();
      const updatedSession: SessionState = {
        ...session,
        sessionId: migratedSessionId,
      };
      setDoc(sessionRef, { activeSessionId: migratedSessionId, updatedAt: Date.now() })
        .catch((e) => console.error('Error migrating activeSessionId:', e))
        .finally(() => {
          setSession(updatedSession);
          localStorage.setItem('geds_session', JSON.stringify(updatedSession));
        });
      return;
    }

    const currentSessionId = session.sessionId;
    let isCancelled = false;
    let unsubscribe: (() => void) | null = null;

    const startSessionWatcher = async () => {
      // Kendi giriş yazmamız bitmeden dinleyiciyi açma (eski oturum kimliğiyle çakışmayı önler)
      if (pendingSessionWriteRef.current) {
        await pendingSessionWriteRef.current;
        pendingSessionWriteRef.current = null;
      }
      if (isCancelled) return;

      unsubscribe = onSnapshot(
        sessionRef,
        (snapshot) => {
          // Yerel önbellekten gelen eski verilerle yanlış çıkış tetiklenmesini engelle
          if (snapshot.metadata.fromCache || !snapshot.exists()) return;

          const data = snapshot.data() as { activeSessionId?: string };
          if (data.activeSessionId && data.activeSessionId !== currentSessionId) {
            console.warn('⚠️ Başka bir cihazdan giriş tespit edildi. Mevcut oturum sonlandırılıyor.');
            handleForcedLogout(CONCURRENT_LOGIN_MESSAGE);
          }
        },
        (error) => {
          console.error('Active session listener error:', error);
        }
      );
    };

    startSessionWatcher();

    return () => {
      isCancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [session.isAuthenticated, session.currentUser?.id, session.sessionId, handleForcedLogout]);

  // Hareketsizlik nedeniyle otomatik çıkış (çoklu sekme ve arka plan destekli)
  useInactivityLogout({
    isAuthenticated: session.isAuthenticated && !!session.currentUser,
    onAutoLogout: handleAutoLogout,
    onExternalLogout: handleExternalLogout,
    timeoutMs: INACTIVITY_TIMEOUT_MS,
  });

  const handleAddEvent = async (event: Event) => {
    // 1. Prepare clean payload (Firestore doesn't like 'undefined')
    const cleanEvent = JSON.parse(JSON.stringify(event));
    if (!cleanEvent.companies) delete cleanEvent.companies;

    // 2. Optimistic Update
    setEvents(prev => [event, ...prev]);

    try {
      console.log("💾 Saving new event to Firestore...", cleanEvent.id);
      await setDoc(doc(db, 'events', cleanEvent.id), cleanEvent);
      console.log("✅ Event saved successfully");
    } catch (e) {
      console.error("❌ Error adding event: ", e);
      // Rollback optimistic update on error
      const cached = localStorage.getItem('geds_events_cache');
      if (cached) setEvents(JSON.parse(cached));
    }
  };

  const handleUpdateEvent = async (updatedEvent: Event) => {
    // 1. Optimistic Update (Immediate UI Refresh)
    setEvents(prev => prev.map(e => e.id === updatedEvent.id ? { ...e, ...updatedEvent, currentCount: e.currentCount } : e));

    try {
      const eventRef = doc(db, 'events', updatedEvent.id);

      // 2. Prepare Payload (Exclude currentCount to avoid overwriting real-time data)
      const { currentCount, companies, ...otherFields } = updatedEvent;

      // Remove undefineds from standard fields
      const cleanPayload = JSON.parse(JSON.stringify(otherFields));

      // 3. Handle 'companies': save if present, delete if empty/undefined
      if (companies && companies.length > 0) {
        cleanPayload.companies = companies;
      } else {
        cleanPayload.companies = deleteField();
      }

      await updateDoc(eventRef, cleanPayload);

      // Update Cache (Success)
      const cachedEvents = events.map(e => e.id === updatedEvent.id ? { ...e, ...updatedEvent, currentCount: e.currentCount } : e);
      localStorage.setItem('geds_events_cache', JSON.stringify(cachedEvents));

      // TanStack Query cache'ini de güncelle (Pasif etkinlikler onSnapshot'tan gelmediği için burada manuel güncellenmeli)
      if (updatedEvent.status === 'PASSIVE') {
        const currentPassive = queryClient.getQueryData<Event[]>(['events', 'passive']) || [];
        queryClient.setQueryData(['events', 'passive'], currentPassive.map(e =>
          e.id === updatedEvent.id ? { ...e, ...updatedEvent, currentCount: e.currentCount } : e
        ));
      }

    } catch (e) {
      console.error("Error updating event: ", e);
    }
  };

  const handleDeleteEvent = async (id: string) => {
    // Optimistic Update
    const remainingEvents = events.filter(e => e.id !== id);
    setEvents(remainingEvents);
    localStorage.setItem('geds_events_cache', JSON.stringify(remainingEvents));
    // Pasif etkinlikler TanStack Query cache'inden geliyor; anında kaybolması için oradan da çıkar
    const previousPassiveSingle = queryClient.getQueryData<Event[]>(['events', 'passive']);
    if (previousPassiveSingle) {
      const nextPassive = previousPassiveSingle.filter(e => e.id !== id);
      queryClient.setQueryData(['events', 'passive'], nextPassive);
      localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(nextPassive));
    }

    try {
      await deleteDoc(doc(db, 'events', id));
    } catch (e) {
      console.error("Error deleting event: ", e);
      // Rollback
      setEvents(events);
      localStorage.setItem('geds_events_cache', JSON.stringify(events));
      if (previousPassiveSingle) {
        queryClient.setQueryData(['events', 'passive'], previousPassiveSingle);
        localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(previousPassiveSingle));
      }
    }
  };

  // Toplu etkinlik silme (yeni özellik - mevcut tekli silme akışını değiştirmez)
  const handleBulkDeleteEvents = async (ids: string[]) => {
    if (!ids || ids.length === 0) return;
    const idSet = new Set(ids);
    const previousEvents = events;
    const previousPassive = queryClient.getQueryData<Event[]>(['events', 'passive']);

    // Optimistic Update
    const remainingEvents = events.filter(e => !idSet.has(e.id));
    setEvents(remainingEvents);
    localStorage.setItem('geds_events_cache', JSON.stringify(remainingEvents));
    if (previousPassive) {
      const nextPassive = previousPassive.filter(e => !idSet.has(e.id));
      queryClient.setQueryData(['events', 'passive'], nextPassive);
      localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(nextPassive));
    }

    try {
      // Firestore batch limiti 500 - güvenli olması için 400'lük parçalar
      const CHUNK_SIZE = 400;
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const batch = writeBatch(db);
        ids.slice(i, i + CHUNK_SIZE).forEach(id => batch.delete(doc(db, 'events', id)));
        await batch.commit();
      }
    } catch (e) {
      console.error("Error bulk deleting events: ", e);
      alert("Toplu silme sırasında bir hata oluştu. Lütfen tekrar deneyin.");
      // Rollback
      setEvents(previousEvents);
      localStorage.setItem('geds_events_cache', JSON.stringify(previousEvents));
      if (previousPassive) {
        queryClient.setQueryData(['events', 'passive'], previousPassive);
        localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(previousPassive));
      }
    }
  };

  // Toplu kullanıcı silme (yeni özellik - mevcut tekli silme akışını değiştirmez)
  const handleBulkDeleteUsers = async (userIds: string[]) => {
    const targetIds = userIds.filter(id => id !== session.currentUser?.id);
    if (targetIds.length === 0) return;
    const results = await Promise.allSettled(targetIds.map(id => deleteUserMutation.mutateAsync(id)));
    const failed = results.filter(r => r.status === 'rejected').length;
    if (failed > 0) {
      console.error(`Bulk delete users: ${failed} kullanıcı silinemedi`);
      alert(`${failed} kullanıcı silinemedi. Lütfen tekrar deneyin.`);
    }
  };

  const handleReactivateEvent = async (id: string) => {
    const reactivatedAt = Date.now();
    autoClosingIdsRef.current.delete(id);
    // Optimistic Update
    const updatedEvents = events.map(e => e.id === id
      ? {
          ...e,
          status: 'ACTIVE' as const,
          completionDuration: undefined,
          completionType: undefined,
          autoClosed: undefined,
          reactivatedAt,
        }
      : e
    );
    setEvents(updatedEvents);
    localStorage.setItem('geds_events_cache', JSON.stringify(updatedEvents));

    const previousPassive = queryClient.getQueryData<Event[]>(['events', 'passive']);
    if (previousPassive) {
      const nextPassive = previousPassive.filter(e => e.id !== id);
      queryClient.setQueryData(['events', 'passive'], nextPassive);
      localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(nextPassive));
    }

    try {
      const eventRef = doc(db, 'events', id);
      await updateDoc(eventRef, {
        status: 'ACTIVE',
        reactivatedAt,
        completionDuration: deleteField(),
        completionType: deleteField(),
        autoClosed: deleteField(),
      });
    } catch (e) {
      console.error("Error reactivating event: ", e);
      // Rollback
      setEvents(events);
      localStorage.setItem('geds_events_cache', JSON.stringify(events));
      if (previousPassive) {
        queryClient.setQueryData(['events', 'passive'], previousPassive);
        localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(previousPassive));
      }
    }
  };

  const handleStartAudit = (eventId: string, companyName?: string) => {
    setActiveEventId(eventId);
    setActiveCompanyName(companyName || null);
  };

  const handleEndAudit = () => {
    setActiveEventId(null);
    setActiveCompanyName(null);
  };

  const handleMarkEventPassive = async (duration: string, completionType: 'COMPLETED' | 'INCOMPLETE' = 'COMPLETED') => {
    if (activeEventId) {
      try {
        setEvents(prev => prev.map(e => e.id === activeEventId
          ? { ...e, status: 'PASSIVE' as const, completionDuration: duration, completionType, autoClosed: false }
          : e
        ));

        const eventRef = doc(db, 'events', activeEventId);
        await updateDoc(eventRef, {
          status: 'PASSIVE',
          completionDuration: duration,
          completionType,
          autoClosed: false,
        });

        refetchPassiveEvents();
      } catch (e) {
        console.error("Error marking audit passive: ", e);
      }
    }
  };

  // --- 3 Saat İçinde Kapatılmayan (Kimlik Okutulmuş) Etkinlikleri Otomatik Sonlandırma ---
  const autoClosingIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!session.isAuthenticated) return;

    const checkAndAutoCloseExpiredEvents = async () => {
      // Yerel önbellekten (localStorage) gelen eski verilerle asla otomatik kapatma yapma!
      if (!hasFreshActiveEventsRef.current) return;

      const now = Date.now();
      const expiredEvents = activeEventsRef.current.filter((event) => {
        if (event.status !== 'ACTIVE') return false;
        // Sadece kimlik okutulmuş ama kapatılması unutulmuş etkinlikleri otomatik kapat
        if ((Number(event.currentCount) || 0) <= 0) return false;
        if (autoClosingIdsRef.current.has(event.id)) return false;

        const endMs = new Date(event.endDate).getTime();
        const startMs = new Date(event.startDate).getTime();
        const baseMs = !isNaN(endMs) ? endMs : startMs;
        if (isNaN(baseMs)) return false;

        // İade edilmiş eski etkinliklerde iade zamanından itibaren yeni 3 saatlik pencere tanı
        const referenceMs = Math.max(baseMs, event.reactivatedAt || 0);
        return now - referenceMs >= AUTO_CLOSE_AFTER_END_MS;
      });

      if (expiredEvents.length === 0) return;

      const closedUpdates: Record<string, { completionDuration: string; completionType: 'COMPLETED' | 'INCOMPLETE' }> = {};

      for (const event of expiredEvents) {
        autoClosingIdsRef.current.add(event.id);

        try {
          // Sunucudan güncel durumu doğrula — zaten kapatılmış (PASSIVE) etkinliğe kesinlikle dokunma
          const eventRef = doc(db, 'events', event.id);
          const freshSnap = await getDocFromServer(eventRef);
          if (!freshSnap.exists()) continue;

          const freshData = freshSnap.data() as Event;
          if (freshData.status !== 'ACTIVE') continue;

          const target = Number(freshData.targetCount) || 0;
          const current = Number(freshData.currentCount) || 0;
          if (current <= 0) {
            autoClosingIdsRef.current.delete(event.id);
            continue;
          }

          const completionType: 'COMPLETED' | 'INCOMPLETE' =
            target > 0 && current >= target ? 'COMPLETED' : 'INCOMPLETE';

          const startMs = new Date(freshData.startDate).getTime();
          const endMs = new Date(freshData.endDate).getTime();
          const durationMs = !isNaN(startMs) && !isNaN(endMs) && endMs > startMs
            ? endMs - startMs
            : AUTO_CLOSE_AFTER_END_MS;

          const hrs = Math.floor(durationMs / 3600000);
          const mins = Math.floor((durationMs % 3600000) / 60000);
          const secs = Math.floor((durationMs % 60000) / 1000);
          const completionDuration = [hrs, mins, secs]
            .map((v) => String(v).padStart(2, '0'))
            .join(':');

          await updateDoc(eventRef, {
            status: 'PASSIVE',
            completionDuration,
            completionType,
            autoClosed: true,
          });

          closedUpdates[event.id] = { completionDuration, completionType };
          console.log(
            `⏰ Etkinlik 3 saat geçtiği için otomatik kapatıldı (${completionType === 'COMPLETED' ? 'Denetimi Bitir' : 'Eksik Personel İle Bitir'}): ${freshData.name}`
          );
        } catch (err) {
          console.error(`Error auto-closing event ${event.id}:`, err);
          autoClosingIdsRef.current.delete(event.id);
        }
      }

      const closedIds = Object.keys(closedUpdates);
      if (closedIds.length === 0) return;

      const newlyClosedEvents: Event[] = expiredEvents
        .filter((e) => Boolean(closedUpdates[e.id]))
        .map((e) => ({
          ...e,
          status: 'PASSIVE' as const,
          completionDuration: closedUpdates[e.id].completionDuration,
          completionType: closedUpdates[e.id].completionType,
          autoClosed: true,
        }));

      setEvents((prev) => {
        const next = prev.map((e) => {
          const upd = closedUpdates[e.id];
          if (!upd) return e;
          return {
            ...e,
            status: 'PASSIVE' as const,
            completionDuration: upd.completionDuration,
            completionType: upd.completionType,
            autoClosed: true,
          };
        });
        localStorage.setItem('geds_events_cache', JSON.stringify(next));
        return next;
      });

      // Sunucudan tüm pasif arşivi yeniden okumak yerine yerel pasif cache'i güncelle (0 ekstra okuma)
      if (newlyClosedEvents.length > 0) {
        const existingPassive = queryClient.getQueryData<Event[]>(['events', 'passive']) || [];
        const closedIdSet = new Set(closedIds);
        const mergedPassive = [
          ...existingPassive.filter((e) => !closedIdSet.has(e.id)),
          ...newlyClosedEvents,
        ];
        queryClient.setQueryData(['events', 'passive'], mergedPassive);
        try {
          localStorage.setItem('geds_passive_events_cache_all', JSON.stringify(mergedPassive));
        } catch {
          // silent
        }
      }

      if (activeEventId && closedUpdates[activeEventId]) {
        setActiveEventId(null);
        setActiveCompanyName(null);
      }
    };

    checkAndAutoCloseExpiredEvents();
    const intervalId = window.setInterval(checkAndAutoCloseExpiredEvents, 60000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [session.isAuthenticated, events, activeEventId, queryClient]);

  const handleFinishAndCloseAudit = async (duration: string) => {
    setActiveEventId(null);
    setActiveCompanyName(null);
  };

  const handleScan = async (entry: ScanEntry) => {
    try {
      const timestamp = Date.now();
      const uniqueId = `${entry.eventId}_${entry.citizen.tc}_${timestamp}`;
      const entryWithUniqueId = { ...entry, id: uniqueId, serverTimestamp: timestamp };

      // 1. OPTIMISTIC LOCAL UPDATE (Instant UI, Zero Reads)
      setScannedEntries(prev => ({
        ...prev,
        [entry.eventId]: [entryWithUniqueId, ...(prev[entry.eventId] || [])]
      }));

      // Update events state locally for immediate progress bar feedback
      setEvents(prev => prev.map(e => e.id === entry.eventId ? { ...e, currentCount: (e.currentCount || 0) + 1 } : e));

      // 2. Write to Firestore in background (only writes, no reads triggered)
      // FIX: Remove undefined fields to prevent Firestore error
      const cleanEntry: any = { ...entryWithUniqueId };
      if (cleanEntry.companyName === undefined) {
        delete cleanEntry.companyName;
      }

      await setDoc(doc(db, 'scanned_entries', uniqueId), cleanEntry);

      const userKey = entry.recordedBy || 'Bilinmiyor';

      // Prepare updates object
      const updates: any = {
        currentCount: increment(1),
        [`userCounts.${userKey}`]: increment(1)
      };

      // Add company count update if available
      if (entry.companyName) {
        const safeComp = entry.companyName.replace(/\./g, '_');
        const safeUser = userKey.replace(/\./g, '_');
        updates[`companyCounts.${safeComp}`] = increment(1);
        updates[`companyUserCounts.${safeComp}__${safeUser}`] = increment(1);
      }

      await updateDoc(doc(db, 'events', entry.eventId), updates);
    } catch (e) {
      console.error("Error adding scan: ", e);
    }
  };

  const handleBulkScan = async (newEntries: ScanEntry[]) => {
    if (newEntries.length === 0) return;
    const eventId = newEntries[0].eventId;

    // 1. OPTIMISTIC LOCAL UPDATE (Instant UI, Zero Reads)
    // Entries update
    setScannedEntries(prev => ({
      ...prev,
      [eventId]: [...newEntries, ...(prev[eventId] || [])]
    }));

    // Events update (Counter) - Dashboard için anında geri bildirim
    setEvents(prev => prev.map(e => {
      if (e.id === eventId) {
        return {
          ...e,
          currentCount: (e.currentCount || 0) + newEntries.length
        };
      }
      return e;
    }));

    try {
      const batch = writeBatch(db);

      newEntries.forEach(entry => {
        const ref = doc(db, 'scanned_entries', entry.id);

        // FIX: Remove undefined fields to prevent Firestore error
        const cleanEntry: any = { ...entry };
        if (cleanEntry.companyName === undefined) {
          delete cleanEntry.companyName;
        }

        batch.set(ref, cleanEntry);
      });

      // Event stats update (Counter logic)
      const eventRef = doc(db, 'events', eventId);

      const batchUserStats: Record<string, number> = {};
      const batchCompanyStats: Record<string, number> = {};
      const batchCompanyUserStats: Record<string, number> = {};

      newEntries.forEach(e => {
        const user = e.recordedBy || 'Bilinmiyor';
        batchUserStats[user] = (batchUserStats[user] || 0) + 1;

        if (e.companyName) {
          const safeName = e.companyName.replace(/\./g, '_');
          const safeUser = user.replace(/\./g, '_');
          batchCompanyStats[safeName] = (batchCompanyStats[safeName] || 0) + 1;
          batchCompanyUserStats[`${safeName}__${safeUser}`] = (batchCompanyUserStats[`${safeName}__${safeUser}`] || 0) + 1;
        }
      });

      const updates: any = { currentCount: increment(newEntries.length) };

      Object.entries(batchUserStats).forEach(([user, count]) => {
        updates[`userCounts.${user}`] = increment(count);
      });

      Object.entries(batchCompanyStats).forEach(([comp, count]) => {
        updates[`companyCounts.${comp}`] = increment(count);
      });

      Object.entries(batchCompanyUserStats).forEach(([key, count]) => {
        updates[`companyUserCounts.${key}`] = increment(count);
      });

      batch.update(eventRef, updates);

      await batch.commit();
    } catch (e) {
      console.error("Error bulk scanning: ", e);
    }
  };

  const handleDeleteScan = async (entry: ScanEntry) => {
    if (!activeEventId) return;

    // 1. OPTIMISTIC LOCAL UPDATE (Instant UI, Zero Reads)
    setScannedEntries(prev => ({
      ...prev,
      [activeEventId]: (prev[activeEventId] || []).filter(e => e.id !== entry.id)
    }));

    // Update events state locally for immediate progress bar feedback
    setEvents(prev => prev.map(e => e.id === activeEventId ? { ...e, currentCount: Math.max(0, (e.currentCount || 0) - 1) } : e));

    try {
      // 2. Write to Firestore in background
      await deleteDoc(doc(db, 'scanned_entries', entry.id));

      const userKey = entry.recordedBy || 'Bilinmiyor';

      const updates: any = {
        currentCount: increment(-1),
        [`userCounts.${userKey}`]: increment(-1)
      };

      if (entry.companyName) {
        const safeComp = entry.companyName.replace(/\./g, '_');
        const safeUser = userKey.replace(/\./g, '_');
        updates[`companyCounts.${safeComp}`] = increment(-1);
        updates[`companyUserCounts.${safeComp}__${safeUser}`] = increment(-1);
      }

      await updateDoc(doc(db, 'events', activeEventId), updates);
    } catch (e) {
      console.error("Error deleting scan: ", e);
    }
  };

  const handleDatabaseUpdate = (freshDatabase: Citizen[]) => {
    // This logic handles retroactive updates for "Not Found" records
    // We iterate through all scanned entries in Firestore that have name "Veri Tabanında"
    // and if found in fresh DB, we update them.

    // Flatten all entries
    Object.values(scannedEntries).flat().forEach(async (entry) => {
      if (entry.citizen.name === 'Veri Tabanında' && entry.citizen.surname === 'Bulunamadı') {
        const foundInDb = freshDatabase.find(c => c.tc === entry.citizen.tc);
        if (foundInDb) {
          // Update Firestore
          try {
            await updateDoc(doc(db, 'scanned_entries', entry.id), {
              citizen: foundInDb
            });
          } catch (e) {
            console.error("Error auto-updating citizen: ", e);
          }
        }
      }
    });
  };

  // Refresh Passive Data (On-Demand)
  const refreshPassiveData = async (eventIds: string[]) => {
    if (eventIds.length === 0) return;

    try {
      const chunks = [];
      for (let i = 0; i < eventIds.length; i += 10) {
        chunks.push(eventIds.slice(i, i + 10));
      }

      const newEntries: ScanEntry[] = [];

      for (const chunk of chunks) {
        const q = query(collection(db, 'scanned_entries'), where('eventId', 'in', chunk));
        const snap = await getDocs(q);
        newEntries.push(...snap.docs.map(d => d.data() as ScanEntry));
      }

      setScannedEntries(prev => {
        const next = { ...prev };
        // Reset entries for requested events to ensure clean update
        eventIds.forEach(eid => next[eid] = []);

        newEntries.forEach(entry => {
          if (!next[entry.eventId]) next[entry.eventId] = [];
          next[entry.eventId].push(entry);
        });
        // Update Cache with new passive data
        const currentCacheStr = localStorage.getItem('geds_scanned_entries_cache');
        let cacheToUpdate = currentCacheStr ? JSON.parse(currentCacheStr) : {};
        // Clear requested keys in cache first (or just overwrite)
        eventIds.forEach(eid => cacheToUpdate[eid] = []);
        newEntries.forEach(entry => {
          cacheToUpdate[entry.eventId].push(entry);
        });
        try {
          localStorage.setItem('geds_scanned_entries_cache', JSON.stringify(cacheToUpdate));
          localStorage.setItem('geds_cache_timestamp', Date.now().toString());
          localStorage.setItem('geds_passive_cache_timestamp', Date.now().toString());
        } catch (storageError) {
          if (storageError instanceof DOMException && (storageError.name === 'QuotaExceededError' || storageError.name === 'NS_ERROR_DOM_QUOTA_REACHED')) {
            console.warn("⚠️ LocalStorage dolu! Eski veriler temizleniyor...");
            localStorage.removeItem('geds_scanned_entries_cache'); // Clear other cache to make room
            try {
              localStorage.setItem('geds_scanned_entries_cache', JSON.stringify(cacheToUpdate));
            } catch (innerError) {
              console.error("❌ Veritabanı çok büyük, belleğe sığmıyor.");
            }
          }
        }
        // Update timestamp on manual refresh
        console.log(`✅ Cached updated passive data for ${eventIds.length} events`);

        return next;
      });
    } catch (e) {
      console.error("Error refreshing passive data:", e);
    }
  };

  const handleAddUser = async (user: User) => {
    try {
      await addUserMutation.mutateAsync(user);
    } catch (e) {
      console.error("Error adding user: ", e);
    }
  };

  const handleUpdateUser = async (updatedUser: User) => {
    try {
      await updateUserMutation.mutateAsync(updatedUser);
    } catch (e) {
      console.error("Error updating user: ", e);
    }
  };

  const handleDeleteUser = async (userId: string) => {
    if (session.currentUser?.id === userId) {
      alert("Kendinizi silemezsiniz!");
      return;
    }
    try {
      await deleteUserMutation.mutateAsync(userId);
    } catch (e) {
      console.error("Error deleting user: ", e);
    }
  };

  const handleSyncEventData = async (eventId: string, silent: boolean = false) => {
    if (!silent && !confirm('Senkronizasyon işlemi veritabanındaki tüm kayıtları tarayacaktır. Devam etmek istiyor musunuz?')) return;
    try {
      // 1. Fetch all entries for this event
      const q = query(collection(db, 'scanned_entries'), where('eventId', '==', eventId));
      const snapshot = await getDocs(q);
      const allEntries = snapshot.docs.map(doc => doc.data() as ScanEntry);

      // 2. Recalculate stats
      const stats = {
        currentCount: allEntries.length,
        userCounts: {} as Record<string, number>,
        companyCounts: {} as Record<string, number>,
        companyUserCounts: {} as Record<string, number>
      };

      allEntries.forEach(entry => {
        const user = entry.recordedBy || 'Bilinmiyor';
        stats.userCounts[user] = (stats.userCounts[user] || 0) + 1;

        if (entry.companyName) {
          const safeComp = entry.companyName.replace(/\./g, '_');
          const safeUser = user.replace(/\./g, '_');
          stats.companyCounts[safeComp] = (stats.companyCounts[safeComp] || 0) + 1;
          const key = `${safeComp}__${safeUser}`;
          stats.companyUserCounts[key] = (stats.companyUserCounts[key] || 0) + 1;
        }
      });

      // 3. Update Event Doc
      await updateDoc(doc(db, 'events', eventId), stats);
      if (!silent) alert('Senkronizasyon başarıyla tamamlandı.');
    } catch (e) {
      console.error(e);
      if (!silent) alert('Hata oluştu.');
    }
  };

  // --- Render Logic ---

  const offlineBanner = !isOnline ? (
    <div
      role="alert"
      className="sticky top-0 z-50 w-full bg-red-600 text-white text-xs sm:text-sm font-semibold px-4 py-2 text-center shadow-md"
    >
      İnternet bağlantısı yok — Sistem çevrimdışı. Bağlantı sağlandığında veriler otomatik senkronize edilecektir.
    </div>
  ) : null;

  if (!session.isAuthenticated || !session.currentUser) {
    return (
      <>
        {offlineBanner}
        <Login
          users={users}
          isLoading={isUsersLoading}
          onLogin={handleLogin}
          isDarkMode={isDarkMode}
          onToggleTheme={toggleTheme}
          onRefreshUsers={async () => await loadUsersFromFirebase(true)}
          logoutNotice={logoutNotice}
          onDismissLogoutNotice={clearLogoutNotice}
          isOnline={isOnline}
        />
      </>
    );
  }

  if (activeEventId) {
    let activeEvent = events.find(e => e.id === activeEventId);
    if (activeEvent) {
      activeEventCache.current = activeEvent;
    } else if (activeEventCache.current && activeEventCache.current.id === activeEventId) {
      activeEvent = activeEventCache.current;
    }

    if (!activeEvent) {
      return (
        <>
          {offlineBanner}
          <div className="flex items-center justify-center min-h-screen bg-gray-900 text-white p-4">
            Hata: Etkinlik bulunamadı veya silindi.
          </div>
        </>
      );
    }

    const currentList = scannedEntries[activeEventId] || [];

    return (
      <>
        {offlineBanner}
        <AuditScreen
          event={activeEvent}
          allEvents={events}
          currentUser={session.currentUser}
          onExit={handleEndAudit}
          onFinish={handleFinishAndCloseAudit}
          onMarkPassive={handleMarkEventPassive}
          onScan={handleScan}
          onBulkScan={handleBulkScan}
          onDelete={handleDeleteScan}
          scannedList={currentList}
          allScannedEntries={scannedEntries}
          onCheckConflict={checkCitizenshipConflict}
          onDatabaseUpdate={handleDatabaseUpdate}
          isDarkMode={isDarkMode}
          activeCompanyName={activeCompanyName}
        />
      </>
    );
  }

  return (
    <>
      {offlineBanner}
      <AdminDashboard
        currentUser={session.currentUser}
        events={events}
        users={users}
        scannedEntries={scannedEntries}
        onLogout={handleLogout}
        onStartAudit={handleStartAudit}
        onAddEvent={handleAddEvent}
        onDeleteEvent={handleDeleteEvent}
        onReactivateEvent={handleReactivateEvent}
        onAddUser={handleAddUser}
        onUpdateUser={handleUpdateUser}
        onDeleteUser={handleDeleteUser}
        onBulkDeleteEvents={handleBulkDeleteEvents}
        onBulkDeleteUsers={handleBulkDeleteUsers}
        onUpdateEvent={handleUpdateEvent}
        onRefreshPassiveData={refreshPassiveData}
        onSyncEvent={handleSyncEventData}
        onRefreshEvents={refetchPassiveEvents}
        isDarkMode={isDarkMode}
        onToggleTheme={toggleTheme}
      />
    </>
  );
};

export default App;