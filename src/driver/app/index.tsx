import Ionicons from '@expo/vector-icons/Ionicons';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import { Image } from 'expo-image';
import { Redirect, router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Linking, Platform, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import TaxiMap, { TRAFFIC_AVAILABLE, type MapHandle } from '@/components/taxi-map';
import { toast } from '@/components/toast';
import { ActionSheet, PersonAvatar, Row, Sheet, Txt, alpha } from '@/components/ui';
import { FreeTripsCard, PaySheet } from '@/driver/components/free-trips';
import { SlideButton } from '@/driver/components/slide-button';
import { nearestHot, nearestUsual, surgeAt, USUAL_COLOR, ZONE_COLOR } from '@/driver/lib/demand';
import { useDriver, waitFeeOf, type Offer, type Trip } from '@/driver/lib/driver-store';
import { fmtDist, guide, maneuverText, nextManeuver, remainingPath, type ManeuverKind } from '@/driver/lib/nav';
import { callNumber } from '@/driver/lib/support';
import { activityColor, GREEN, ORANGE, VIOLET } from '@/driver/lib/theme';
import { say, type PhraseKey } from '@/driver/lib/voice';
import { TARIFF_ART } from '@/lib/cars';
import { TARIFFS, type LatLng, type Place } from '@/lib/data';
import { errorText } from '@/lib/api';
import { messagePassenger } from '@/lib/driver-api';
import { popularPlaces } from '@/lib/trip-api';
import { distanceKm, groupDigits, som } from '@/lib/geo';
import { useStore } from '@/lib/store';
import { F } from '@/lib/theme';
import { fmtTime } from '@/lib/format';
import { tr, tx, trPlace, route, flipRTL } from '@/lib/i18n';

// panel ikonkalari ranglari
const AMBER = '#F5A524';
const RED = '#E5484D';

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
/** Talab ishorasi xaritada shuncha vaqt turadi, keyin yo'qoladi */
const HINT_MS = 6000;

const PAY: Record<string, { label: string; icon: keyof typeof Ionicons.glyphMap }> = {
  cash: { label: tx('Naqd'), icon: 'cash-outline' },
  card: { label: tx('Karta'), icon: 'card-outline' },
  balance: { label: tx('Balans'), icon: 'wallet-outline' },
};
const go = (path: string) => router.push(path as never);
const etaMin = (km: number, kmh = 30) => Math.max(1, Math.round((km / kmh) * 60));
const clock = (min: number) => { const d = new Date(Date.now() + min * 60000); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** Sekundiga bir marta yangilanadigan vaqt */
function useNow(active = true, every = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const iv = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(iv);
  }, [active, every]);
  return now;
}

/** Hali haydovchi profili yo'q — ro'yxatdan o'tishga (ilova shartnoma yoki boshqa sahifada ochilib qolmaydi) */
export default function DriverIndex() {
  const { profile } = useDriver();
  if (!profile) return <Redirect href={'/register' as never} />;
  return <DriverHome />;
}

function DriverHome() {
  const { colors: c } = useStore();
  const d = useDriver();
  const insets = useSafeAreaInsets();
  const map = useRef<MapHandle>(null);
  const [sheetH, setSheetH] = useState(300);
  const [demand, setDemand] = useState(true);
  // tirbandlik manbai bo'lsa — yoqilgan holda boshlanadi
  const [traffic, setTraffic] = useState(TRAFFIC_AVAILABLE);
  const { trip, offer, pos, summary } = d;

  // Xaritani mashinaga ergashtirish
  const [follow, setFollow] = useState(true);
  // safarda — navigator kamerasi (telefonda yo'nalishga burilib, qiya), bo'sh paytda — talab xaritasi masshtabi
  const inTrip = !!trip;
  const { heading } = d;
  useEffect(() => {
    if (!follow || offer) return;
    if (inTrip) map.current?.follow(pos, heading);
    else map.current?.center(pos, false);
  }, [pos, heading, offer, follow, inTrip]);
  // Taklif kelganda butun yo'lni ko'rsatish
  useEffect(() => {
    if (offer) map.current?.fit([pos, offer.order.pickup, offer.order.destination]);
    // faqat yangi taklifda
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offer?.order.id]);

  // Yo'lovchi bahosi
  const { lastRating, clearRating } = d;
  useEffect(() => {
    if (!lastRating) return;
    toast(lastRating.tip ? tr("Yo'lovchi {stars} baho berdi · +{tip} choy puli", { stars: '★'.repeat(lastRating.stars), tip: som(lastRating.tip) }) : tr("Yo'lovchi {stars} baho berdi", { stars: '★'.repeat(lastRating.stars) }), 'star');
    clearRating();
  }, [lastRating, clearRating]);

  const shown = offer?.order ?? trip?.order;
  const stage = trip?.stage;
  const path = stage === 'toPickup' ? trip?.approach : stage === 'inride' ? trip?.order.route.coords : undefined;
  // navigator yo'li (server burilishlari bilan) kelgan bo'lsa — o'sha; chizishda bosib o'tilgan qismi ko'rsatilmaydi
  const navPath = d.nav?.coords ?? path;
  const ahead = navPath ? remainingPath(navPath, pos) : undefined;
  const showZones = demand && !trip && !offer && !summary;
  const liveZones = d.zones.filter(z => z.kind === 'live').length;
  // talab xaritasi yoqilganda hududlar ko'rinadigan masshtabga keladi
  const showDemand = () => {
    const next = !demand;
    setDemand(next);
    if (next && d.zones.length) {
      setFollow(false);
      map.current?.fit([pos, ...d.zones.map(z => z.center)]);
    }
  };
  const toggleTraffic = () => {
    // manba yo'q (vebda kalit sozlanmagan) — tugma yoqilgandek ko'rinib, bo'sh xaritani ko'rsatmasin
    if (!TRAFFIC_AVAILABLE) { toast(tr("Tirbandlik telefondagi ilovada ko'rinadi (vebda xarita kaliti sozlanmagan)"), 'information-circle'); return; }
    setTraffic(v => !v);
  };
  const hot = d.online && showZones ? nearestHot(d.zones, pos) : null;
  const usual = showZones ? nearestUsual(d.zones, pos) : null;
  const hereSurge = surgeAt(d.zones, pos);
  // pastki ishora: asosiy gap, izoh, belgi va rang (tone yo'q — kulrang)
  const hotNow = hereSurge > 1 || !!hot || liveZones > 0;
  const hint: { title: string; sub: string; icon: 'flame' | 'time' | 'leaf-outline'; tone?: string } = hereSurge > 1
    ? { title: tr('Siz yuqori talab hududidasiz'), sub: tr('Narx ×{surge} — shu yerda kuting', { surge: hereSurge.toFixed(1) }), icon: 'flame', tone: ZONE_COLOR[hereSurge >= 1.8 ? 3 : hereSurge >= 1.4 ? 2 : 1] }
    : hot
    ? {
      title: hot.zone.surge > 1 ? tr('Talab ×{surge}', { surge: hot.zone.surge.toFixed(1) }) : tr('Gavjum hudud yaqinda'),
      sub: tr("{km} km · bosing — xaritada ko'rsatiladi", { km: hot.km.toFixed(1) }), icon: 'flame', tone: ZONE_COLOR[hot.zone.level],
    }
    : hotNow
    ? { title: tr('Jonli talab · {n} ta hudud', { n: liveZones }), sub: tr("To'q sariq joylarda buyurtma tezroq keladi"), icon: 'flame', tone: ZONE_COLOR[2] }
    : usual
    ? {
      title: tr('Hozir talab past'),
      sub: usual.zone.title
        ? tr('Odatda gavjum: {title} · {km} km', { title: usual.zone.title, km: usual.km.toFixed(1) })
        : tr('Odatda gavjum joylar binafsha rangda · {km} km', { km: usual.km.toFixed(1) }),
      icon: 'time', tone: USUAL_COLOR,
    }
    : { title: tr("Hozircha gavjum hudud yo'q"), sub: tr("Talab paydo bo'lsa, xaritada ko'rinadi"), icon: 'leaf-outline' };
  // Ishora doim ekranda turmaydi: bir necha soniya ko'rinib, so'ng yo'qoladi. Yana chiqadi — talab xaritasi
  // (olov tugmasi) qayta yoqilganda yoki haydovchi yuqori talab hududiga kirganda/chiqqanda.
  // hududlar hali yuklanmagan bo'lsa ('wait') — kutiladi, aks holda ishora «gavjum hudud yo'q» bilan chiqib ketardi
  const hintKey = !demand ? null : !d.zones.length ? 'wait' : hereSurge > 1 ? 'here' : 'area';
  const lastHint = useRef<string | null>(null);
  const [hintOn, setHintOn] = useState(false);
  const [hintFade] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!hintKey) lastHint.current = null;
    if (!hintKey || hintKey === 'wait' || !showZones || lastHint.current === hintKey) return;
    lastHint.current = hintKey;
    setHintOn(true);
    hintFade.setValue(0);
    Animated.timing(hintFade, { toValue: 1, duration: 250, useNativeDriver: true }).start();
    const t = setTimeout(() => {
      Animated.timing(hintFade, { toValue: 0, duration: 400, useNativeDriver: true }).start(({ finished }) => { if (finished) setHintOn(false); });
    }, HINT_MS);
    // taklif yoki safar boshlansa ishora qaytib chiqmaydi — u allaqachon ko'rsatilgan
    return () => { clearTimeout(t); setHintOn(false); };
  }, [hintKey, showZones, hintFade]);
  // ishora bosilganda: eng yaqin gavjum joyga, bo'lmasa barcha jonli hududlarga, bo'lmasa odatda gavjum joyga
  const goToDemand = () => {
    if (hereSurge > 1) return;
    setFollow(false);
    if (hot) map.current?.center(hot.zone.center, false);
    else if (liveZones) map.current?.fit([pos, ...d.zones.filter(z => z.kind === 'live').map(z => z.center)]);
    else if (usual) map.current?.center(usual.zone.center, false);
  };

  return (
    <View style={{ flex: 1, backgroundColor: c.bg }}>
      <TaxiMap
        ref={map}
        initial={pos}
        pickup={shown?.pickup}
        destination={shown?.destination}
        route={offer ? offer.order.route.coords : ahead}
        driverPath={ahead}
        driverPos={pos}
        driverHeading={d.heading}
        showPickup={!!shown && stage !== 'inride'}
        showNearby={false}
        zones={showZones ? d.zones : undefined}
        radar={d.online && !trip && !offer && !summary}
        bottomPad={sheetH}
        overlayBottom={sheetH}
        topPad={insets.top + (trip ? 150 : 70)}
        onDragStart={() => setFollow(false)}
        locationGranted={!d.autopilot}
        traffic={traffic}
      />

      {/* Yuqori panel */}
      {trip ? (
        <NavBanner trip={trip} path={navPath} pos={pos} top={insets.top + 8} />
      ) : (
        <View style={[styles.top, { paddingTop: insets.top + 8 }]} pointerEvents="box-none">
          <Pressable onPress={() => go('/menu')} style={[styles.round, { backgroundColor: c.surface }]} accessibilityLabel={tr('Menyu')}>
            <Ionicons name="menu" size={24} color={c.text} />
            <View style={[styles.actBadge, { backgroundColor: activityColor(d.activity), borderColor: c.surface }]}><Text style={styles.actBadgeText}>{d.activity}</Text></View>
          </Pressable>
          <Pressable onPress={() => go('/earnings')} style={[styles.balance, { backgroundColor: c.surface }]} accessibilityLabel={tr('Balans')}>
            <Ionicons name="wallet" size={18} color={c.brandDeep} />
            <Text style={[styles.balanceText, { color: c.text }]} numberOfLines={1}>{som(d.balance)}</Text>
          </Pressable>
          <Pressable onPress={showDemand} style={[styles.round, { backgroundColor: demand ? ORANGE : c.surface }]} accessibilityLabel={tr('Talab xaritasi')}>
            <Ionicons name="flame" size={22} color={demand ? '#fff' : c.text} />
          </Pressable>
        </View>
      )}

      <StatusBanner top={insets.top + (trip ? 158 : 70)} />

      {/* Talab haqida ishora: ikki qatorda — asosiy gap va izoh; bosilsa xarita o'sha joyga boradi. Bir necha
          soniyadan keyin yo'qoladi (talab hududlari xaritada qoladi, olov tugmasi ishorani qayta chiqaradi) */}
      {showZones && hintOn && (
        <AnimatedPressable onPress={goToDemand} style={[styles.hint, { bottom: sheetH + 30, backgroundColor: c.surface, opacity: hintFade, transform: [{ translateY: hintFade.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) }] }]} accessibilityRole="button" accessibilityLabel={`${hint.title}. ${hint.sub}`}>
          <View style={[styles.hintDot, { backgroundColor: hint.tone ?? c.surface3 }]}>
            <Ionicons name={hint.icon} size={15} color={hint.tone ? '#fff' : c.text} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt v="small" numberOfLines={1} maxFontSizeMultiplier={1.2} style={{ fontFamily: F.bold }}>{hint.title}</Txt>
            <Txt v="tiny" muted numberOfLines={1} maxFontSizeMultiplier={1.2}>{hint.sub}</Txt>
          </View>
          {hereSurge <= 1 && d.zones.length > 0 && <Ionicons name="chevron-forward" size={16} color={c.faint} />}
        </AnimatedPressable>
      )}

      {/* Tirbandlik */}
      {!offer && (
        <Pressable onPress={toggleTraffic} style={[styles.locate, { bottom: sheetH + 84, backgroundColor: traffic ? GREEN : c.surface }]} accessibilityLabel={tr('Tirbandlik')}>
          <MaterialCommunityIcons name="traffic-light" size={22} color={traffic ? '#fff' : c.text} />
        </Pressable>
      )}

      {/* Joylashuvga qaytish */}
      <Pressable onPress={() => { setFollow(true); map.current?.center(pos, true); }} style={[styles.locate, { bottom: sheetH + 30, backgroundColor: c.surface }]} accessibilityLabel={tr('Mashinamga qaytish')}>
        <Ionicons name={follow ? 'navigate' : 'navigate-outline'} size={20} color={follow ? c.accent : c.text} />
      </Pressable>

      {/* Pastki panel */}
      <View onLayout={e => setSheetH(e.nativeEvent.layout.height)} style={[styles.sheet, { backgroundColor: c.surface, paddingBottom: insets.bottom + 14, shadowColor: c.shadow }]}>
        <View style={[styles.grab, { backgroundColor: c.line }]} />
        {/* yangi taklif hamma narsadan ustun — javobsiz qolib faollik kamaymasin */}
        {offer ? <OfferPanel offer={offer} /> : summary ? <SummaryPanel /> : trip ? <TripPanel trip={trip} /> : <HomePanel />}
      </View>
    </View>
  );
}

/* ---------- GPS va aloqa holati ---------- */
function StatusBanner({ top }: { top: number }) {
  const d = useDriver();
  let icon: keyof typeof Ionicons.glyphMap, text: string, action: (() => void) | undefined, color: string;
  if (d.gps === 'denied') {
    icon = 'location-outline'; color = '#E5484D'; text = tr("Joylashuvga ruxsat yo'q — buyurtmalar kelmaydi");
    // telefonda — tizim sozlamalari, vebda — brauzer ruxsatini qayta so'rash
    action = () => { if (Platform.OS !== 'web') Linking.openSettings().catch(() => {}); d.retryGps(); };
  } else if (d.gps === 'searching') {
    icon = 'locate-outline'; color = '#D97706'; text = tr('GPS signali qidirilmoqda…');
  } else if (!d.live) {
    icon = 'cloud-offline-outline'; color = '#D97706'; text = tr("Aloqa yo'q — qayta ulanmoqda…");
  } else {
    return null;
  }
  return (
    <Pressable onPress={action} disabled={!action} style={[styles.status, { top, backgroundColor: color }]} accessibilityLabel={text}>
      <Ionicons name={icon} size={16} color="#fff" />
      <Text style={styles.statusText} numberOfLines={1}>{text}</Text>
      {action ? <Text style={styles.statusAction}>{tr('Ruxsat berish')}</Text> : null}
    </Pressable>
  );
}

/* ---------- Navigator banneri ---------- */
const MANEUVER_ICON: Record<ManeuverKind, keyof typeof MaterialCommunityIcons.glyphMap> = {
  left: 'arrow-left-top-bold', right: 'arrow-right-top-bold', sharpLeft: 'arrow-left-top-bold', sharpRight: 'arrow-right-top-bold',
  slightLeft: 'arrow-top-left-thick', slightRight: 'arrow-top-right-thick', roundabout: 'rotate-left',
  uturn: 'arrow-u-left-top-bold', straight: 'arrow-up-bold', arrive: 'flag-checkered',
};
// ovozli kliplari bor burilishlar (to'g'riga va manzil alohida aytiladi)
const SPOKEN: Partial<Record<ManeuverKind, true>> = { left: true, right: true, sharpLeft: true, sharpRight: true, uturn: true, slightLeft: true, slightRight: true };
const nowPhrase = (kind: ManeuverKind, exit?: number): PhraseKey | null => {
  if (kind === 'roundabout') return exit && exit >= 1 && exit <= 5 ? (`roundabout_${exit}` as PhraseKey) : null;
  return SPOKEN[kind] ? (`turn_${kind}` as PhraseKey) : null;
};
const prePhrase = (kind: ManeuverKind, distM: number): PhraseKey | null =>
  SPOKEN[kind] || kind === 'roundabout' ? (`pre${distM >= 350 ? 400 : distM >= 250 ? 300 : 200}_${kind}` as PhraseKey) : null;

function NavBanner({ trip, path, pos, top }: { trip: Trip; path?: LatLng[]; pos: LatLng; top: number }) {
  const d = useDriver();
  const plan = d.nav;
  const m = plan ? guide(plan, pos) : nextManeuver(path ?? [], pos);
  const target = trip.stage === 'inride' ? trip.order.destination : trip.order.pickup;
  // server vaqti (tirbandlik koeffitsienti bilan) qolgan yo'lga mutanosib; reja bo'lmasa — shahar tezligi
  const min = plan ? Math.max(1, Math.round((plan.min * m.leftKm) / Math.max(0.05, plan.km))) : etaMin(m.leftKm);

  // Ovozli yo'riqnoma: burilishdan ~400 m oldin va burilish oldidan; manzilga yetganda
  const spoken = useRef(new Set<string>());
  // yo'l qayta tuzilsa burilishlar raqami o'zgaradi — kalitga reja vaqti qo'shiladi
  const key = `${trip.order.id}:${trip.stage}:${plan?.at ?? 0}`;
  const hasPath = !!path && trip.stage !== 'waiting';
  useEffect(() => {
    if (!hasPath) return;
    const s = spoken.current;
    const once = (id: string, phrase: PhraseKey) => { if (!s.has(id)) { s.add(id); say(phrase); } };
    if (m.kind === 'arrive') { once(`${key}:arrive`, trip.stage === 'inride' ? 'arriveDest' : 'arrivePickup'); return; }
    if (m.at < 0 || m.kind === 'straight') return;
    const id = `${key}:${m.at}`;
    if (m.distM <= 90) {
      s.add(`${id}:pre`);
      const now = nowPhrase(m.kind, m.exit);
      if (now) once(`${id}:now`, now);
    } else if (m.distM <= 450 && m.distM >= 150) {
      // oldindan ogohlantirish 200 / 300 / 400 m ga yaxlitlanadi
      const pre = prePhrase(m.kind, m.distM);
      if (pre) once(`${id}:pre`, pre);
    }
  }, [hasPath, key, m.kind, m.at, m.distM, m.exit, trip.stage]);
  const external = () => {
    const { latitude: la, longitude: lo } = target;
    const app = d.navApp === 'yandex' ? `yandexnavi://build_route_on_map?lat_to=${la}&lon_to=${lo}` : `google.navigation:q=${la},${lo}`;
    const web = d.navApp === 'yandex' ? `https://yandex.uz/maps/?rtext=~${la},${lo}&rtt=auto` : `https://www.google.com/maps/dir/?api=1&destination=${la},${lo}&travelmode=driving`;
    Linking.openURL(app).catch(() => Linking.openURL(web).catch(() => toast(tr('Navigator ochilmadi'), 'alert-circle')));
  };
  if (trip.stage === 'waiting' || !path) {
    return (
      <View style={[styles.navWrap, { top }]} pointerEvents="none">
        <View style={[styles.nav, { backgroundColor: '#11161F' }]}>
          <View style={styles.navIcon}><Ionicons name="person" size={30} color="#7CE0A8" /></View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.navDist, { fontSize: 20 }]}>{tr('Mijozni kutyapsiz')}</Text>
            <Text style={styles.navText} numberOfLines={2}>{tr('«Haydovchi yetib keldi» xabari yuborildi · {title}', { title: trPlace(trip.order.pickup.title) })}</Text>
          </View>
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.navWrap, { top }]} pointerEvents="box-none">
      <View style={styles.nav}>
        <View style={styles.navIcon}><MaterialCommunityIcons name={m.offRoute ? 'map-marker-path' : MANEUVER_ICON[m.kind]} size={40} color="#fff" /></View>
        <View style={{ flex: 1 }}>
          <Text style={[styles.navDist, m.offRoute && { fontSize: 21 }]}>{m.offRoute ? tr("Yo'ldan chiqdingiz") : m.kind === 'arrive' ? tr('Yetib keldingiz') : fmtDist(m.distM)}</Text>
          {m.offRoute ? (
            <Text style={styles.navText} numberOfLines={1}>{tr("Yangi yo'nalish hisoblanmoqda…")}</Text>
          ) : m.kind === 'arrive' ? (
            <Text style={styles.navText} numberOfLines={1}>{trPlace(target.title)}</Text>
          ) : m.street ? (
            <>
              <Text style={styles.navStreet} numberOfLines={1}>{m.street}</Text>
              <Text style={styles.navText} numberOfLines={1}>{maneuverText(m)}</Text>
            </>
          ) : (
            <Text style={styles.navText} numberOfLines={1}>{tr('dan keyin {turn}', { turn: maneuverText(m) })}</Text>
          )}
        </View>
        <Pressable onPress={external} style={styles.navExt} accessibilityLabel={tr('Tashqi navigator')}>
          <Ionicons name="navigate-circle" size={26} color="#fff" />
          <Text style={styles.navExtText}>{d.navApp === 'yandex' ? 'Yandex' : 'Google'}</Text>
        </Pressable>
      </View>
      {m.then && !m.offRoute ? (
        <View style={styles.navThen}>
          <Text style={styles.navThenText}>{tr('keyin')}</Text>
          <MaterialCommunityIcons name={MANEUVER_ICON[m.then]} size={20} color="#fff" />
        </View>
      ) : null}
      <View style={styles.navEta}>
        <Text style={styles.navEtaBig}>{tr('{min} daq', { min })}</Text>
        <Text style={styles.navEtaText}>{tr('{km} km · {time} da', { km: m.leftKm.toFixed(1), time: clock(min) })}</Text>
        <View style={{ flex: 1 }} />
        <Text style={styles.navEtaText} numberOfLines={1}>{trip.stage === 'inride' ? tr('Manzilga') : tr('Mijozga')}</Text>
      </View>
    </View>
  );
}

/* ---------- Bosh panel: liniyaga chiqish va vidjetlar ---------- */
function HomePanel() {
  const { colors: c } = useStore();
  const d = useDriver();
  const { setPayPrompt } = d;
  const now = useNow(d.online, 15000);
  const [sure, setSure] = useState(false);
  const [homeSheet, setHomeSheet] = useState(false);
  // «Uyga» uchun joylar serverdan: haydovchiga eng yaqin mashhur joylar
  const [homePlaces, setHomePlaces] = useState<Place[]>([]);
  const homeFrom = homeSheet ? d.pos : null;
  useEffect(() => {
    if (!homeFrom) return;
    let alive = true;
    popularPlaces(homeFrom).then(list => { if (alive) setHomePlaces(list.slice(0, 8)); }).catch(() => {});
    return () => { alive = false; };
    // faqat oyna ochilganda
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeSheet]);
  const [pulse] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!d.online) return;
    const loop = Animated.loop(Animated.timing(pulse, { toValue: 1, duration: 1600, easing: Easing.out(Easing.quad), useNativeDriver: true }));
    loop.start();
    return () => { loop.stop(); pulse.setValue(0); };
  }, [d.online, pulse]);
  const ms = d.onlineMsToday(now);
  const hm = tr('{h} s {m} d', { h: Math.floor(ms / 3600000), m: Math.floor((ms % 3600000) / 60000) });
  const tariffNames = d.activeTariffs.map(id => tr(TARIFFS.find(t => t.id === id)?.name ?? id));
  const approvedDocs = d.requiredDocs.filter(k => d.docs[k].status === 'approved').length;
  const inReview = d.requiredDocs.some(k => d.docs[k].status === 'review');
  // liniyaga chiqishdan oldingi to'siq: blok, hujjatlar yoki faol tarif yo'q
  const block = d.blocked
    ? { title: tr('Hisob bloklangan'), sub: d.blocked.reason, icon: 'lock-closed' as const, to: '/support' }
    : !d.docsApproved
    ? { title: inReview ? tr('Hujjatlar tekshirilmoqda') : tr('Hujjatlarni yuklang'), sub: tr('{approvedDocs} / {length} tasdiqlangan · liniyaga chiqish uchun kerak', { approvedDocs, length: d.requiredDocs.length }), icon: inReview ? 'time' as const : 'document-text' as const, to: '/documents', docs: d.requiredDocs.map(k => d.docs[k].status) }
    : !d.activeTariffs.length ? { title: tr('Tarifni yoqing'), sub: tr("Shartlari bajarilgan tarif yo'q yoki hammasi o'chiq"), icon: 'car' as const, to: '/profile' }
    : !d.canWork
    ? {
      title: d.freeTripsEnded ? tr('{n} ta bepul buyurtma tugadi', { n: d.freeTrips }) : tr("Hisobingizni to'ldiring"),
      sub: tr('Davom etish uchun kamida {sum} · bosing', { sum: som(d.topUpNeeded) }), icon: 'wallet' as const, pay: true as const,
    } : null;

  return (
    <View style={{ gap: 14 }}>
      {d.notice ? (
        <View style={[styles.notice, { backgroundColor: c.accentSoft }]} accessibilityLabel={tr('Operator xabari')}>
          <View style={[styles.noticeIcon, { backgroundColor: c.accent }]}><Ionicons name="megaphone" size={18} color="#fff" /></View>
          <View style={{ flex: 1, gap: 2 }}>
            {d.notice.title ? <Txt v="h3" color={c.accent}>{d.notice.title}</Txt> : null}
            {d.notice.text ? <Txt v="small" color={c.text}>{d.notice.text}</Txt> : null}
            <Txt v="tiny" faint>{tr('YUMS operatori · {time}', { time: fmtTime(d.notice.at) })}</Txt>
          </View>
          <Pressable onPress={d.dismissNotice} hitSlop={10} accessibilityLabel={tr('Xabarni yopish')}><Ionicons name="close" size={20} color={c.muted} /></Pressable>
        </View>
      ) : null}
      <FreeTripsCard />
      {d.online ? (
        <Pressable onPress={() => setSure(true)} style={[styles.mainBtn, { backgroundColor: alpha(GREEN, 0.12), borderColor: GREEN, borderWidth: 2 }]} accessibilityLabel={tr('Liniyada')}>
          <View style={styles.pulseWrap}>
            <Animated.View style={[styles.pulseRing, { borderColor: GREEN, opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.9, 0] }), transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.5, 1.8] }) }] }]} />
            <View style={[styles.pulseDot, { backgroundColor: GREEN }]} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.mainTitle, { color: GREEN }]} maxFontSizeMultiplier={TILE_SCALE}>{tr('Liniyadasiz')}</Text>
            <Txt v="small" muted maxFontSizeMultiplier={TILE_SCALE}>{!d.docsApproved ? tr("Hujjatlar qayta tekshirilmoqda — buyurtmalar tekshiruvdan so'ng keladi") : d.live ? tr("Buyurtma qidirilmoqda · YUMS yo'lovchilari") : tr('Buyurtma qidirilmoqda · aloqa tiklanmoqda')}{d.homeDest ? tr(' · uyga: {title}', { title: d.homeDest.title }) : ''}</Txt>
          </View>
          <Ionicons name="power" size={22} color={GREEN} />
        </Pressable>
      ) : block ? (
        <Pressable onPress={() => ('pay' in block ? setPayPrompt(true) : go(block.to))} style={({ pressed }) => [styles.mainBtn, { backgroundColor: c.surface2, transform: [{ scale: pressed ? 0.98 : 1 }] }]} accessibilityLabel={block.title}>
          <View style={[styles.blockIcon, { backgroundColor: alpha(c.brand, 0.16) }]}><Ionicons name={block.icon} size={22} color={c.brand} /></View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[styles.mainTitle, { color: c.text }]} maxFontSizeMultiplier={TILE_SCALE}>{block.title}</Text>
            <Txt v="small" muted numberOfLines={3} maxFontSizeMultiplier={TILE_SCALE}>{block.sub}</Txt>
            {'docs' in block && block.docs ? (
              // har bir hujjat — bitta bo'lak: yashil tasdiqlangan, sariq tekshiruvda, qizil rad etilgan
              <View style={styles.docBar}>
                {block.docs.map((st, i) => (
                  <View key={i} style={[styles.docSeg, { backgroundColor: st === 'approved' ? GREEN : st === 'review' ? AMBER : st === 'rejected' ? RED : c.surface3 }]} />
                ))}
              </View>
            ) : null}
          </View>
          <Ionicons name="chevron-forward" size={20} color={c.faint} style={flipRTL()} />
        </Pressable>
      ) : (
        <Pressable onPress={() => d.setOnline(true)} style={({ pressed }) => [styles.mainBtn, { backgroundColor: c.brand, transform: [{ scale: pressed ? 0.98 : 1 }] }]} accessibilityLabel={tr('Liniyaga chiqish')}>
          <View style={[styles.powerIcon, { backgroundColor: 'rgba(14,21,37,0.1)' }]}><Ionicons name="power" size={22} color="#0E1525" /></View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.mainTitle, { color: '#0E1525' }]} maxFontSizeMultiplier={TILE_SCALE}>{tr('Liniyaga chiqish')}</Text>
            <Text style={styles.mainSub} maxFontSizeMultiplier={TILE_SCALE}>{d.activity < 40 ? tr('Faollik past — buyurtmalar kamroq keladi') : tr('Buyurtmalarni qabul qilishni boshlang')}</Text>
          </View>
        </Pressable>
      )}

      {/* bugungi ko'rsatkichlar: bitta kartada, ustunlar ingichka chiziq bilan ajratilgan — rangli ikonkalarsiz,
          rang faqat ma'noli joyda (faollik darajasi) */}
      <View style={[styles.stats, { backgroundColor: c.surface2 }]}>
        <Stat label={tr('Faollik')} onPress={() => go('/quality')}>
          <Fit style={[styles.statValue, { color: activityColor(d.activity) }]} min={0.5}>{d.activity}</Fit>
          <View style={[styles.wBar, { backgroundColor: alpha(c.text, 0.08) }]}><View style={{ width: `${d.activity}%`, height: 3, borderRadius: 2, backgroundColor: activityColor(d.activity) }} /></View>
        </Stat>
        <View style={[styles.statSep, { backgroundColor: alpha(c.text, 0.08) }]} />
        <Stat label={tr('Bugun')} onPress={() => go('/earnings')}>
          <Fit style={[styles.statValue, { color: c.text, fontSize: fitSize(groupDigits(d.today.sum)) }]} min={0.5}>{groupDigits(d.today.sum)}</Fit>
          <Fit style={[styles.statSub, { color: c.muted }]}>{tr("so'm · {count} ta", { count: d.today.count })}</Fit>
        </Stat>
        <View style={[styles.statSep, { backgroundColor: alpha(c.text, 0.08) }]} />
        <Stat label={tr('Liniyada')} onPress={() => go('/earnings')}>
          <Fit style={[styles.statValue, { color: c.text, fontSize: fitSize(hm) }]} min={0.5}>{hm}</Fit>
          <Fit style={[styles.statSub, { color: c.muted }]}>{tr('bugun')}</Fit>
        </Stat>
      </View>
      {/* tezkor o'tishlar: reyting, «Uyga» rejimi, tariflar — bir xil oddiy tugmalar */}
      <View style={styles.actions}>
        <QuickAction icon="star" iconColor={AMBER} text={d.rating.toFixed(2)} label={tr('Reyting')} onPress={() => go('/quality')} />
        <QuickAction icon={d.homeDest ? 'home' : 'home-outline'} text={d.homeDest ? trPlace(d.homeDest.title) : tr('Uyga')} label={tr("Uyga yo'nalish")} active={!!d.homeDest} onPress={() => setHomeSheet(true)} />
        <QuickAction icon="car-outline" text={tariffNames.length ? (tariffNames.length > 1 ? `${tariffNames[0]} +${tariffNames.length - 1}` : tariffNames[0]) : tr('Tariflar')} label={tr('Tariflar')} onPress={() => go('/profile')} />
      </View>

      <PaySheet visible={d.payPrompt} onClose={() => setPayPrompt(false)} />
      <ActionSheet
        visible={sure}
        onClose={() => setSure(false)}
        header={<View style={{ alignItems: 'center', gap: 4 }}><Txt v="h3">{tr('Liniyadan chiqasizmi?')}</Txt><Txt v="small" muted style={{ textAlign: 'center' }}>{tr('Bugun liniyada: {hm}. Yangi buyurtmalar kelmaydi.', { hm })}</Txt></View>}
        groups={[[{ icon: 'power', title: tr('Liniyadan chiqish'), danger: true, onPress: () => { setSure(false); d.setOnline(false); } }]]}
      />
      <Sheet visible={homeSheet} onClose={() => setHomeSheet(false)} title={tr("Uyga yo'nalish")}>
        <Txt v="small" muted>{tr('Buyurtmalar tanlagan manzilingiz tomonga taklif qilinadi. Kuniga {HOME_USES_PER_DAY} marta yoqish mumkin — bugun {homeUsesLeft} ta qoldi.', { HOME_USES_PER_DAY: d.rules.homeUsesPerDay, homeUsesLeft: d.homeUsesLeft })}</Txt>
        {d.homeDest && (
          <Pressable onPress={() => { d.setHomeDest(null).then(ok => { if (ok) { setHomeSheet(false); toast(tr("«Uyga» rejimi o'chirildi"), 'home-outline'); } }); }} style={[styles.placeRow, { backgroundColor: c.dangerSoft }]}>
            <Ionicons name="close-circle" size={20} color={c.danger} /><Txt v="h3" color={c.danger}>{tr("O'chirish · {title}", { title: trPlace(d.homeDest.title) })}</Txt>
          </Pressable>
        )}
        {homePlaces.map(p => (
          <Pressable key={p.title} disabled={d.homeDest?.title === p.title}
            onPress={() => {
              d.setHomeDest(p).then(ok => {
                if (!ok) return;
                setHomeSheet(false);
                toast(tr('Buyurtmalar «{title}» tomonga', { title: trPlace(p.title) }), 'home');
              });
            }}
            style={[styles.placeRow, { backgroundColor: d.homeDest?.title === p.title ? c.accentSoft : c.surface2 }]}>
            <Ionicons name="location" size={18} color={c.accent} />
            <View style={{ flex: 1 }}><Txt v="h3" numberOfLines={1}>{trPlace(p.title)}</Txt>{p.subtitle ? <Txt v="tiny" muted numberOfLines={1}>{trPlace(p.subtitle)}</Txt> : null}</View>
            <Txt v="tiny" muted>{tr('{distanceKm} km', { distanceKm: distanceKm(d.pos, p).toFixed(1) })}</Txt>
          </Pressable>
        ))}
      </Sheet>
    </View>
  );
}

type IconName = keyof typeof Ionicons.glyphMap;

/** Uzun qiymat (katta summa, «12 s 45 d») kartaga sig'ishi uchun shrift kichrayadi */
const fitSize = (text: string) => (text.length > 10 ? 15 : text.length > 8 ? 17 : 21);

/** Bosh paneldagi kartalar telefonning katta shrifti bilan ham buzilmasligi uchun: shrift ko'pi bilan
 *  shuncha kattalashadi, sig'masa — kesilmasdan kichrayadi (kichik ekran, ruscha uzun so'zlar) */
const TILE_SCALE = 1.15;

function Fit({ style, min = 0.7, children }: { style: StyleProp<TextStyle>; min?: number; children: React.ReactNode }) {
  return <Text style={style} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={min} maxFontSizeMultiplier={TILE_SCALE}>{children}</Text>;
}

/** Ko'rsatkichlar kartasining bitta ustuni: kichik nom, katta qiymat, ostida izoh */
function Stat({ label, children, onPress }: { label: string; children: React.ReactNode; onPress?: () => void }) {
  const { colors: c } = useStore();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.stat, { opacity: pressed ? 0.55 : 1 }]} accessibilityRole="button" accessibilityLabel={label}>
      <Fit style={[styles.statLabel, { color: c.muted }]}>{label}</Fit>
      {children}
    </Pressable>
  );
}

/** Tezkor o'tish tugmasi: oq fon, ingichka chegara, ikonka matn rangida; yoqilgan holatda — urg'u rangida */
function QuickAction({ icon, iconColor, text, label, onPress, active }: { icon: IconName; iconColor?: string; text: string; label: string; onPress?: () => void; active?: boolean }) {
  const { colors: c } = useStore();
  const fg = active ? c.accent : c.text;
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [styles.action, { backgroundColor: active ? alpha(c.accent, 0.08) : pressed ? c.surface2 : c.surface, borderColor: active ? alpha(c.accent, 0.5) : c.line }]} accessibilityRole="button" accessibilityLabel={label}>
      <Ionicons name={icon} size={17} color={iconColor ?? (active ? c.accent : c.muted)} />
      <View style={{ flexShrink: 1, minWidth: 0 }}><Fit style={[styles.actionText, { color: fg }]}>{text}</Fit></View>
    </Pressable>
  );
}

/* ---------- Buyurtma taklifi ---------- */
function OfferPanel({ offer }: { offer: Offer }) {
  const { colors: c } = useStore();
  const d = useDriver();
  const o = offer.order;
  const tariff = TARIFFS.find(t => t.id === o.tariffId);
  const now = useNow(true, 250);
  const leftMs = Math.max(0, offer.expiresAt - now);
  const [left] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const ms = Math.max(0, offer.expiresAt - Date.now());
    left.setValue(ms / offer.total);
    const a = Animated.timing(left, { toValue: 0, duration: ms, easing: Easing.linear, useNativeDriver: false });
    a.start();
    return () => a.stop();
  }, [offer, left]);
  const toHome = d.homeDest && distanceKm(o.destination, d.homeDest) < 3;
  const chainFrom = offer.chain ? trPlace(d.trip?.order.destination.title) : undefined;
  const pickupMin = Math.max(1, Math.round(offer.distanceKm * 2.2));

  return (
    <View style={{ gap: 14 }}>
      <Row gap={6} style={{ flexWrap: 'wrap' }}>
        {offer.chain ? <Tag icon="link" text={tr('Zanjir')} bg={VIOLET} fg="#fff" /> : null}
        <Tag text={tr(tariff?.name ?? o.tariffId)} bg={c.ink} fg={c.bg} />
        <Tag icon={PAY[o.payment]?.icon} text={tr(PAY[o.payment]?.label ?? o.payment)} bg={c.surface2} fg={c.text} />
        {o.surge ? <Tag icon="flame" text={`×${o.surge.toFixed(1)}`} bg={ORANGE} fg="#fff" /> : null}
        {toHome ? <Tag icon="home" text={tr("Uyga yo'lda")} bg={c.accentSoft} fg={c.accent} /> : null}
        {o.options.includes('ac') ? <Tag icon="snow" text={tr('Konditsioner')} bg={c.surface2} fg={c.text} /> : null}
      </Row>

      <Row style={{ alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.price, { color: c.text }]}>{som(o.price)}</Text>
          <Txt v="small" muted>{tr('Sizga {price} · komissiya {commission}', { price: som(o.earning), commission: som(Math.max(0, o.price - o.earning)) })}</Txt>
        </View>
        <Image source={TARIFF_ART[o.tariffId] ?? TARIFF_ART.start} style={{ width: 92, height: 50 }} contentFit="contain" />
      </Row>

      <View style={[styles.routeBox, { backgroundColor: c.surface2 }]}>
        <Stop color="#0F1E3D" big={chainFrom ? tr('{min} daq · {km} km · safardan keyin', { min: pickupMin, km: offer.distanceKm }) : tr('{min} daq · {km} km', { min: pickupMin, km: offer.distanceKm })} title={trPlace(o.pickup.title)} />
        <View style={[styles.stopLine, { backgroundColor: c.line }]} />
        <Stop color={c.brand} big={tr('{min} daq · {km} km', { min: o.route.min, km: o.route.km.toFixed(1) })} title={trPlace(o.destination.title)} />
      </View>

      {chainFrom ? <Txt v="small" color={VIOLET} style={{ fontFamily: F.bold, marginTop: -6 }}>{tr('Joriy safar ({chainFrom}) tugagach boshlanadi', { chainFrom })}</Txt> : null}

      <Row gap={10}>
        <PersonAvatar name={o.passenger.name} gender={o.passenger.gender} size={34} />
        <Txt v="h3">{o.passenger.name}</Txt>
        <Txt v="small" muted>★ {o.passenger.rating.toFixed(1)}</Txt>
        {o.comment ? <Txt v="small" muted numberOfLines={1} style={{ flex: 1, textAlign: 'right' }}>💬 {tr(o.comment)}</Txt> : null}
      </Row>

      <Row gap={10}>
        <Pressable onPress={d.decline} style={[styles.declineBtn, { backgroundColor: c.surface2 }]} accessibilityLabel={tr('Rad etish')}>
          <Ionicons name="close" size={28} color={c.text} />
        </Pressable>
        <Pressable onPress={d.accept} style={({ pressed }) => [styles.acceptBtn, { backgroundColor: alpha(c.brand, 0.45), transform: [{ scale: pressed ? 0.98 : 1 }] }]} accessibilityLabel={tr('Qabul qilish')}>
          <Animated.View style={[styles.acceptFill, { backgroundColor: c.brand, width: left.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} />
          <Text style={styles.acceptText}>{tr('Qabul qilish')}</Text>
          <Text style={styles.acceptSec}>{Math.ceil(leftMs / 1000)}</Text>
        </Pressable>
      </Row>
      <Txt v="tiny" faint style={{ textAlign: 'center', marginTop: -6 }}>{tr("Qabul qilish: faollik +{accept} · rad etish yoki o'tkazib yuborish: {decline}", { accept: d.rules.activity.accept, decline: d.rules.activity.decline })}</Txt>
    </View>
  );
}

function Tag({ text, icon, bg, fg }: { text: string; icon?: keyof typeof Ionicons.glyphMap; bg: string; fg: string }) {
  return (
    <View style={[styles.tag, { backgroundColor: bg }]}>
      {icon ? <Ionicons name={icon} size={13} color={fg} /> : null}
      <Text style={[styles.tagText, { color: fg }]}>{text}</Text>
    </View>
  );
}

function Stop({ color, big, title }: { color: string; big: string; title: string }) {
  return (
    <Row gap={12}>
      <View style={[styles.stopDot, { backgroundColor: color }]} />
      <View style={{ flex: 1 }}>
        <Txt v="h3">{big}</Txt>
        <Txt v="small" muted numberOfLines={1}>{title}</Txt>
      </View>
    </Row>
  );
}

/* ---------- Faol safar ---------- */
const QUICK = [tx('Yetib keldim, kutyapman'), tx('5 daqiqada boraman'), tx('Qayerdasiz?'), tx('Tirbandlik, biroz kechikaman')];

function TripPanel({ trip }: { trip: Trip }) {
  const { colors: c } = useStore();
  const d = useDriver();
  const o = trip.order;
  const now = useNow(trip.stage !== 'toPickup');
  const [more, setMore] = useState(false);
  const [chat, setChat] = useState(false);
  const call = () => setChat(true);
  const tell = (text: string) => messagePassenger(o.id, text).then(() => toast(tr('Xabar yuborildi'), 'paper-plane')).catch(error => toast(errorText(error), 'alert-circle'));
  const waited = trip.arrivedAt ? Math.max(0, (now - trip.arrivedAt) / 1000) : 0;
  const paid = Math.max(0, waited - d.rules.freeWaitSec);
  const waitFee = trip.stage === 'waiting' ? waitFeeOf(d.rules, trip.arrivedAt, now) : trip.waitFee;
  const total = o.price + waitFee;
  const noShowAt = d.rules.freeWaitSec + d.rules.noShowAfterSec;
  const canNoShow = trip.stage === 'waiting' && waited >= noShowAt;

  // Pullik kutish boshlanganini ovozda aytish (bir marta)
  const paidStarted = paid > 0;
  const paidSaid = useRef('');
  useEffect(() => {
    if (paidStarted && paidSaid.current !== o.id) { paidSaid.current = o.id; say('paidWait'); }
  }, [paidStarted, o.id]);

  return (
    <View style={{ gap: 14 }}>
      <Row style={{ alignItems: 'flex-start' }}>
        <View style={{ flex: 1 }}>
          <Txt v="tiny" muted style={styles.caps}>{trip.stage === 'toPickup' ? tr('Mijozga boring') : trip.stage === 'waiting' ? tr('Mijozni kutish') : tr("Yo'lda · manzilga")}</Txt>
          <Txt v="h2" numberOfLines={1}>{trPlace(trip.stage === 'inride' ? o.destination.title : o.pickup.title)}</Txt>
        </View>
        <Pressable onPress={() => setMore(true)} style={[styles.moreBtn, { backgroundColor: c.surface2 }]} accessibilityLabel={tr("Ko'proq")}>
          <Ionicons name="ellipsis-horizontal" size={20} color={c.text} />
        </Pressable>
      </Row>

      {trip.stage === 'waiting' && (
        <View style={[styles.waitBox, { backgroundColor: paid > 0 ? '#FEF3E2' : alpha(GREEN, 0.1) }]}>
          <View style={{ flex: 1 }}>
            <Txt v="small" color={paid > 0 ? '#B45309' : GREEN} style={{ fontFamily: F.bold }}>{paid > 0 ? tr('Pullik kutish') : tr('Bepul kutish')}</Txt>
            <Text style={[styles.waitTime, { color: paid > 0 ? '#B45309' : GREEN }]}>{paid > 0 ? mmss(paid) : mmss(d.rules.freeWaitSec - waited)}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Txt v="tiny" muted>{paid > 0 ? tr('{sum}/daq', { sum: som(d.rules.waitPerMin) }) : tr('keyin pullik')}</Txt>
            {paid > 0 ? <Txt v="h3" color="#B45309">+{som(waitFee)}</Txt> : <Txt v="small" muted>{tr('Mijozga xabar yuborildi')}</Txt>}
          </View>
        </View>
      )}

      {trip.stage === 'inride' && (
        <View style={[styles.meter, { backgroundColor: c.surface2 }]}>
          <View style={{ flex: 1 }}>
            <Txt v="tiny" muted style={styles.caps}>{tr('Taksometr · {label}', { label: tr(PAY[o.payment]?.label ?? '') })}</Txt>
            <Text style={[styles.meterPrice, { color: c.text }]}>{som(total)}</Text>
            {trip.waitFee ? <Txt v="tiny" muted>{tr('shundan kutish: {waitFee}', { waitFee: som(trip.waitFee) })}</Txt> : <Txt v="tiny" muted>{o.surge ? tr("qat'iy narx · ×{surge}", { surge: o.surge.toFixed(1) }) : tr("qat'iy narx")}</Txt>}
          </View>
          <Ionicons name="speedometer-outline" size={34} color={c.faint} />
        </View>
      )}

      {d.next && (
        <View style={[styles.nextChip, { backgroundColor: alpha(VIOLET, 0.1) }]}>
          <Ionicons name="link" size={16} color={VIOLET} />
          <Txt v="small" color={VIOLET} numberOfLines={1} style={{ flex: 1, fontFamily: F.bold }}>{tr('Keyingi: {title} · {price}', { title: trPlace(d.next.pickup.title), price: som(d.next.price) })}</Txt>
        </View>
      )}

      <View style={[styles.passenger, { backgroundColor: c.surface2 }]}>
        <PersonAvatar name={o.passenger.name} gender={o.passenger.gender} size={42} />
        <View style={{ flex: 1 }}>
          <Txt v="h3">{o.passenger.name}</Txt>
          <Txt v="small" muted numberOfLines={1}>★ {o.passenger.rating.toFixed(1)} · {tr(PAY[o.payment]?.label ?? '')}{o.comment ? ` · ${tr(o.comment)}` : ''}</Txt>
        </View>
        <Pressable onPress={() => setChat(true)} style={[styles.circle, { backgroundColor: c.accentSoft }]} accessibilityLabel={tr('Xabar')}><Ionicons name="chatbubble" size={18} color={c.accent} /></Pressable>
        <Pressable onPress={call} style={[styles.circle, { backgroundColor: c.okSoft }]} accessibilityLabel={tr("Qo'ng'iroq")}><Ionicons name="call" size={18} color={c.ok} /></Pressable>
      </View>

      {trip.stage === 'toPickup' && <SlideButton title={tr('Yetib keldim')} onConfirm={d.arrived} icon="location" />}
      {trip.stage === 'waiting' && <SlideButton title={tr('Safarni boshlash')} onConfirm={d.startRide} icon="play" />}
      {trip.stage === 'inride' && <SlideButton title={tr('Yakunlash · {sum}', { sum: som(total) })} onConfirm={d.finishRide} color={GREEN} textColor="#fff" icon="checkmark" />}

      <ActionSheet
        visible={more}
        onClose={() => setMore(false)}
        header={<Txt v="small" muted style={{ textAlign: 'center' }}>{route(trPlace(o.pickup.title), trPlace(o.destination.title))} · {som(o.price)}</Txt>}
        groups={[
          [
            { icon: 'chatbubbles', title: tr('Mijozga xabar yozish'), sub: tr("Raqami yashirin — xabar ilovasiga boradi"), onPress: () => { setMore(false); call(); } },
            { icon: 'headset', title: tr('Yordam markazi'), sub: tr('Chat · javob 2 daqiqada'), onPress: () => { setMore(false); go('/support-chat'); } },
            { icon: 'shield-checkmark', title: tr('Xavfsizlik · 112'), sub: tr('Favqulodda vaziyatda'), onPress: () => { setMore(false); callNumber('112'); } },
          ],
          trip.stage === 'waiting' ? [{
            icon: 'person-remove', title: tr('Mijoz chiqmadi'), color: '#D97706',
            sub: canNoShow ? tr('Faollik kamaymaydi · buyurtma yopiladi') : tr('{time} dan keyin mumkin', { time: mmss(noShowAt - waited) }),
            onPress: () => { setMore(false); if (canNoShow) d.noShow(); else toast(tr('«Mijoz chiqmadi» {time} dan keyin', { time: mmss(noShowAt - waited) }), 'time-outline'); },
          }] : [],
          [
            ...(d.next ? [{ icon: 'unlink' as const, title: tr('Keyingi buyurtmadan voz kechish'), sub: tr('Faollik {cancel}', { cancel: d.rules.activity.cancel }), danger: true, onPress: () => { setMore(false); d.cancelNext(); } }] : []),
            ...(trip.stage === 'inride' ? [] : [{ icon: 'close-circle' as const, title: tr('Buyurtmani bekor qilish'), sub: tr('Faollik {cancel}', { cancel: d.rules.activity.cancel }), danger: true, onPress: () => { setMore(false); d.cancelTrip(); } }]),
          ],
        ]}
      />
      <ActionSheet
        visible={chat}
        onClose={() => setChat(false)}
        header={<Txt v="h3" style={{ textAlign: 'center' }}>{tr('{name}ga xabar', { name: o.passenger.name })}</Txt>}
        groups={[QUICK.map(q => ({ icon: 'chatbubble-ellipses-outline' as const, title: tr(q), onPress: () => { setChat(false); tell(tr(q)); } }))]}
      />
    </View>
  );
}

/* ---------- Safar yakuni: hisob-kitob ---------- */
function SummaryPanel() {
  const { colors: c } = useStore();
  const d = useDriver();
  const [stars, setStars] = useState(0);
  if (!d.summary) return null;
  const e = d.summary.earning;
  const total = e.price + (e.waitFee ?? 0);
  const fee = e.fee ?? d.commission;
  const cash = e.payment === 'cash';
  return (
    <View style={{ gap: 14 }}>
      <Row>
        <View style={[styles.doneIcon, { backgroundColor: alpha(GREEN, 0.14) }]}><Ionicons name="checkmark" size={26} color={GREEN} /></View>
        <View style={{ flex: 1 }}>
          <Txt v="h2">{tr('Safar yakunlandi')}</Txt>
          <Txt v="small" muted numberOfLines={1}>{tr('{from} → {to} · {km} km · {min} daq', { from: trPlace(e.from), to: trPlace(e.to), km: e.km, min: e.min })}</Txt>
        </View>
      </Row>
      <View style={[styles.payBox, { backgroundColor: cash ? c.brand : alpha(GREEN, 0.12) }]}>
        <Ionicons name={cash ? 'cash' : 'card'} size={26} color={cash ? '#0E1525' : GREEN} />
        <View style={{ flex: 1 }}>
          <Txt v="small" color={cash ? '#0E1525' : GREEN} style={{ fontFamily: F.bold }}>{cash ? tr("Yo'lovchidan naqd oling") : tr("Kartadan to'landi — balansga tushadi")}</Txt>
          <Text style={[styles.payTotal, { color: cash ? '#0E1525' : c.text }]}>{som(total)}</Text>
        </View>
      </View>
      <View style={{ gap: 6 }}>
        <Line label={tr('Safar narxi')} value={som(e.price)} />
        {e.waitFee ? <Line label={tr('Pullik kutish')} value={som(e.waitFee)} /> : null}
        <Line label={tr('YUMS komissiyasi')} value={fee ? `−${som(fee)}` : tr('Bepul')} color={fee ? c.danger : GREEN} />
        <Line label={tr('Sizning daromadingiz')} value={som(total - fee)} bold />
      </View>
      <View style={{ alignItems: 'center', gap: 6 }}>
        <Txt v="small" muted>{tr('{passenger}ni baholang', { passenger: d.summary.passenger })}</Txt>
        <Row gap={8}>
          {[1, 2, 3, 4, 5].map(n => (
            <Pressable key={n} onPress={() => setStars(n)} hitSlop={4} accessibilityLabel={tr('{n} yulduz', { n })}>
              <Ionicons name={n <= stars ? 'star' : 'star-outline'} size={34} color={n <= stars ? '#F5A524' : c.faint} />
            </Pressable>
          ))}
        </Row>
      </View>
      {d.trip ? <Txt v="small" color={VIOLET} style={{ textAlign: 'center', fontFamily: F.bold }}>{tr('Zanjir: keyingi mijoz — {title}', { title: trPlace(d.trip.order.pickup.title) })}</Txt> : null}
      <Pressable onPress={() => d.closeSummary(stars || undefined)} style={({ pressed }) => [styles.mainBtn, { backgroundColor: c.brand, justifyContent: 'center', transform: [{ scale: pressed ? 0.98 : 1 }] }]} accessibilityLabel={tr('Davom etish')}>
        <Text style={[styles.mainTitle, { color: '#0E1525' }]}>{d.trip ? tr('Keyingi mijozga') : d.online ? tr('Keyingi buyurtma') : tr('Davom etish')}</Text>
      </Pressable>
    </View>
  );
}

function Line({ label, value, color, bold }: { label: string; value: string; color?: string; bold?: boolean }) {
  return (
    <Row style={{ justifyContent: 'space-between' }}>
      <Txt v={bold ? 'h3' : 'small'} muted={!bold}>{label}</Txt>
      <Txt v={bold ? 'h3' : 'small'} color={color} style={{ fontFamily: F.bold }}>{value}</Txt>
    </Row>
  );
}

const shadow = { shadowOpacity: 0.14, shadowRadius: 10, shadowOffset: { width: 0, height: 4 }, elevation: 4 };

const styles = StyleSheet.create({
  top: { position: 'absolute', left: 0, right: 0, top: 0, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  round: { width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', ...shadow },
  actBadge: { position: 'absolute', right: -4, bottom: -4, minWidth: 26, height: 20, borderRadius: 10, borderWidth: 2, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  actBadgeText: { color: '#fff', fontFamily: F.heavy, fontSize: 10 },
  balance: { flex: 1, height: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 16, ...shadow },
  balanceText: { fontFamily: F.heavy, fontSize: 17, letterSpacing: -0.3 },
  status: { position: 'absolute', left: 14, right: 14, height: 40, borderRadius: 20, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, ...shadow },
  statusText: { flex: 1, color: '#fff', fontFamily: F.bold, fontSize: 13.5 },
  statusAction: { color: '#fff', fontFamily: F.heavy, fontSize: 13, textDecorationLine: 'underline' },
  nextChip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 14 },
  hint: { position: 'absolute', left: 14, right: 74, minHeight: 50, borderRadius: 25, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 7, paddingStart: 8, paddingEnd: 12, ...shadow },
  hintDot: { width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' },
  locate: { position: 'absolute', right: 14, width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', ...shadow },
  sheet: { position: 'absolute', left: 0, right: 0, bottom: 0, borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingHorizontal: 16, paddingTop: 10, shadowOpacity: 0.14, shadowRadius: 20, shadowOffset: { width: 0, height: -6 }, elevation: 16 },
  grab: { width: 40, height: 5, borderRadius: 3, alignSelf: 'center', marginBottom: 12 },
  // navigator
  navWrap: { position: 'absolute', left: 10, right: 10, gap: 6 },
  nav: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: '#1B5E3A', borderRadius: 22, padding: 12, ...shadow },
  navIcon: { width: 58, height: 58, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.14)', alignItems: 'center', justifyContent: 'center' },
  navDist: { color: '#fff', fontFamily: F.heavy, fontSize: 28, letterSpacing: -0.8 },
  navStreet: { color: '#fff', fontFamily: F.bold, fontSize: 16.5, letterSpacing: -0.2 },
  navThen: { flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start', backgroundColor: '#1B5E3A', borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6, ...shadow },
  navThenText: { color: 'rgba(255,255,255,0.85)', fontFamily: F.bold, fontSize: 13 },
  navText: { color: 'rgba(255,255,255,0.85)', fontFamily: F.semi, fontSize: 14 },
  navExt: { alignItems: 'center', gap: 1, paddingHorizontal: 6 },
  navExtText: { color: 'rgba(255,255,255,0.8)', fontFamily: F.bold, fontSize: 10 },
  navEta: { flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start', backgroundColor: '#11161F', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8, minWidth: '62%', ...shadow },
  navEtaBig: { color: '#7CE0A8', fontFamily: F.heavy, fontSize: 16 },
  navEtaText: { color: 'rgba(255,255,255,0.75)', fontFamily: F.semi, fontSize: 13 },
  // bosh panel
  mainBtn: { minHeight: 72, borderRadius: 22, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12 },
  notice: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14, borderRadius: 18 },
  noticeIcon: { width: 36, height: 36, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  mainTitle: { fontFamily: F.heavy, fontSize: 19, letterSpacing: -0.4 },
  mainSub: { fontFamily: F.semi, fontSize: 12.5, color: 'rgba(14,21,37,0.65)' },
  powerIcon: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  pulseWrap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pulseRing: { position: 'absolute', width: 30, height: 30, borderRadius: 15, borderWidth: 3 },
  pulseDot: { width: 14, height: 14, borderRadius: 7 },
  stats: { flexDirection: 'row', alignItems: 'stretch', borderRadius: 18, paddingVertical: 12 },
  stat: { flex: 1, minWidth: 0, paddingHorizontal: 14, gap: 3 },
  statSep: { width: 1, marginVertical: 2 },
  statLabel: { fontFamily: F.semi, fontSize: 12.5 },
  statValue: { fontFamily: F.heavy, fontSize: 21, letterSpacing: -0.5 },
  statSub: { fontFamily: F.semi, fontSize: 11.5, marginTop: -2 },
  actions: { flexDirection: 'row', gap: 8 },
  action: { flex: 1, minWidth: 0, minHeight: 46, borderRadius: 14, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 8 },
  actionText: { flexShrink: 1, fontFamily: F.bold, fontSize: 14 },
  blockIcon: { width: 46, height: 46, borderRadius: 15, alignItems: 'center', justifyContent: 'center' },
  docBar: { flexDirection: 'row', gap: 4, marginTop: 6 },
  docSeg: { flex: 1, height: 4, borderRadius: 2 },
  wBar: { height: 3, borderRadius: 2, marginTop: 7, overflow: 'hidden' },
  placeRow: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 14 },
  // taklif
  tag: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 10 },
  tagText: { fontFamily: F.bold, fontSize: 12.5 },
  price: { fontFamily: F.heavy, fontSize: 38, letterSpacing: -1.2 },
  routeBox: { borderRadius: 18, padding: 14 },
  stopDot: { width: 12, height: 12, borderRadius: 6 },
  stopLine: { width: 2, height: 16, marginLeft: 5, marginVertical: 2 },
  declineBtn: { width: 66, height: 66, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  acceptBtn: { flex: 1, height: 66, borderRadius: 22, overflow: 'hidden', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10 },
  acceptFill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  acceptText: { fontFamily: F.heavy, fontSize: 19, color: '#0E1525' },
  acceptSec: { fontFamily: F.heavy, fontSize: 15, color: '#0E1525', opacity: 0.6, minWidth: 22 },
  // safar
  caps: { fontFamily: F.bold, textTransform: 'uppercase', letterSpacing: 0.6 },
  moreBtn: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  waitBox: { flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 18 },
  waitTime: { fontFamily: F.heavy, fontSize: 34, letterSpacing: -1 },
  meter: { flexDirection: 'row', alignItems: 'center', padding: 14, borderRadius: 18 },
  meterPrice: { fontFamily: F.heavy, fontSize: 32, letterSpacing: -1 },
  passenger: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 18 },
  circle: { width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' },
  // yakun
  doneIcon: { width: 48, height: 48, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
  payBox: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 20 },
  payTotal: { fontFamily: F.heavy, fontSize: 30, letterSpacing: -1 },
});
