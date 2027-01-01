import React, { useCallback, useEffect, useMemo, useState } from "react";
import { View, Text, Pressable, StyleSheet, ScrollView, Switch, Linking, Modal, Platform, Alert, ActivityIndicator } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { LinearGradient } from "expo-linear-gradient";
import { C, S, R, fmt } from "@/src/lib/theme";
import { api } from "@/src/lib/api";
import { useAuth } from "@/src/lib/auth";
import { isAdminCourierUser } from "@/src/lib/roleRoute";
import { pointUrl, getCurrentLocation } from "@/src/lib/geo";
import zarramarketLogo from "../assets/images/zarramarket-logo.png";

type FinalizeMap = Record<number, "delivered" | "returned">;
type HubTab = "new" | "confirmed" | "history";
/** Oddiy kuryer tablar */
type CourierTab = "new" | "active" | "history";

function orderGroupKey(o: any): string {
  if (o?.group_id) return String(o.group_id);
  const num = String(o?.number || "");
  const m = num.match(/#?(\d+)/);
  if (m) return m[1];
  return String(o?.id || Math.random());
}
function orderBaseNumber(o: any): string {
  const num = String(o?.number || "");
  const m = num.match(/#?(\d+)/);
  return m ? `#${m[1]}` : num || "—";
}
function groupOrdersList(list: any[]): { key: string; baseNumber: string; parts: any[]; total: number; head: any }[] {
  const map = new Map<string, any[]>();
  for (const o of list || []) {
    const k = orderGroupKey(o);
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(o);
  }
  return Array.from(map.entries()).map(([key, parts]) => {
    parts.sort((a, b) => String(a.number || "").localeCompare(String(b.number || "")));
    const total = parts.reduce((s, x) => s + (Number(x.total) || 0), 0);
    return { key, baseNumber: orderBaseNumber(parts[0]), parts, total, head: parts[0] || {} };
  });
}


const RECEIPT_SELLER_NAME = "ZarraMarket";

// Chek oynasi uchun logotipning to'liq manzili (assets papkasidagi rasm)
const receiptLogoUrl = () => {
  const src: any = zarramarketLogo;
  const uri = typeof src === "string" ? src : src?.uri || src?.default?.uri || src?.default || "";
  if (!uri || typeof window === "undefined") return "";
  return new URL(String(uri), window.location.origin).href;
};

const escapeHtml = (value: any) => String(value ?? "")
  .replace(/&/g, "&amp;")
  .replace(/</g, "&lt;")
  .replace(/>/g, "&gt;")
  .replace(/\"/g, "&quot;")
  .replace(/'/g, "&#39;");

const orderDateLabel = (value?: string) => {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("ru-RU");
};

// Mijoz izohi: checkout uni "comment" nomi bilan yuboradi
const orderNote = (order: any) => String(order?.client_note || order?.comment || "").trim();

/** Bir nechta do'kon buyurtmasini bitta chek uchun birlashtirish */
function mergeGroupOrders(parts: any[]): any {
  const list = parts || [];
  const head = list[0] || {};
  const items: any[] = [];
  let subtotal = 0;
  let delivery_fee = 0;
  let discount = 0;
  let total = 0;
  for (const o of list) {
    subtotal += Number(o.subtotal || 0);
    delivery_fee += Number(o.delivery_fee || 0);
    discount += Number(o.discount || 0);
    total += Number(o.total || 0);
    for (const it of o.items || []) {
      const shop = o.shop_name || o.seller_name || "";
      const name = it.name;
      const label =
        typeof name === "object"
          ? { ...(name || {}), uz: `${shop ? shop + " • " : ""}${name?.uz || name?.ru || "Mahsulot"}` }
          : `${shop ? shop + " • " : ""}${name || "Mahsulot"}`;
      items.push({ ...it, name: label, _shop: shop, _order_number: o.number });
    }
  }
  const nums = list.map((o) => o.number).filter(Boolean).join(", ");
  return {
    ...head,
    id: head.id,
    number: orderBaseNumber(head) + (list.length > 1 ? ` (${list.length} do'kon)` : ""),
    items,
    subtotal,
    delivery_fee,
    discount,
    total,
    shop_names: list.map((o) => o.shop_name).filter(Boolean).join(", "),
    _parts: list,
    _part_numbers: nums,
  };
}


const itemUnitContents = (item: any) => {
  const mode = item.sale_mode || item.unit_type || "piece";
  const upb = Number(item.units_per_box || 0);
  if (mode === "kg" || item.unit_type === "kg") return "1 kg";
  if (mode === "box" && upb > 0) return `${upb} dona`;
  return "1 dona";
};

const itemPiecePrice = (item: any) => {
  const mode = item.sale_mode || item.unit_type || "piece";
  const upb = Number(item.units_per_box || 0);
  const price = Number(item.price || 0);
  if (mode === "box" && upb > 0) return price / upb;
  return price;
};

const receiptRowsHtml = (order: any) => {
  const rows: string[] = [];
  let n = 0;
  (order.items || []).forEach((item: any) => {
    n += 1;
    const qty = Number(item.qty || 0);
    const linePrice = Number(item.price || 0);
    const total = qty * linePrice;
    const contents = itemUnitContents(item);
    const piecePrice = itemPiecePrice(item);
    rows.push(`
    <tr>
      <td>${n}</td>
      <td>${escapeHtml(item.name?.uz || item.name || "Mahsulot")}${item.variation ? ` • ${escapeHtml(item.variation)}` : ""}</td>
      <td>${escapeHtml(fmt(linePrice))}</td>
      <td>${escapeHtml(contents)}</td>
      <td>${escapeHtml(fmt(piecePrice))}</td>
      <td>${qty}</td>
      <td>${escapeHtml(fmt(total))}</td>
    </tr>`);
    const extraQty = Number(item.extra_qty || 0);
    const extraPay = Number(item.extra_client_price || 0);
    if (extraQty > 0 && extraPay > 0) {
      n += 1;
      rows.push(`
    <tr>
      <td>${n}</td>
      <td>${escapeHtml((item.name?.uz || item.name || "Mahsulot") + " — ortiqcha " + extraQty + " kg")}</td>
      <td>${escapeHtml(fmt(extraPay))}</td>
      <td>1 kg</td>
      <td>${escapeHtml(fmt(extraPay))}</td>
      <td>${extraQty}</td>
      <td>${escapeHtml(fmt(extraPay))}</td>
    </tr>`);
    }
  });
  return rows.join("");
};

const buildReceiptHtml = (order: any) => {
  const subtotal = Number(order.subtotal || 0);
  const deliveryFee = Number(order.delivery_fee || 0);
  const discount = Number(order.discount || 0);
  const total = Number(order.total || 0);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(order.number || "Chek")}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; background:#f3f4f6; margin:0; padding:24px; color:#111827; }
    .sheet { width: 860px; max-width: 100%; margin: 0 auto; background:#fff; border:1px solid #111; padding:18px 18px 22px; }
    .header-title { text-align:center; font-weight:700; font-size:16px; margin-bottom:10px; }
    .meta-grid { display:grid; grid-template-columns:1fr 1fr; gap:20px; font-size:13px; line-height:1.45; margin-bottom:12px; }
    .meta-grid strong { display:inline-block; min-width:88px; }
    table { width:100%; border-collapse:collapse; font-size:12px; }
    th, td { border:1px solid #333; padding:6px 7px; vertical-align:top; }
    th { background:#f3f4f6; text-align:left; }
    td:nth-child(1), td:nth-child(4), td:nth-child(6) { text-align:center; }
    td:nth-child(3), td:nth-child(5), td:nth-child(7) { text-align:right; white-space:nowrap; }
    .summary { margin-top:12px; margin-left:auto; width:320px; font-size:13px; }
    .sum-row { display:flex; justify-content:space-between; padding:4px 0; border-bottom:1px dashed #cbd5e1; }
    .sum-row.total { font-size:16px; font-weight:700; border-bottom:0; padding-top:10px; }
    .footer { display:flex; justify-content:space-between; gap:20px; margin-top:22px; font-size:13px; }
    .sign { flex:1; border-top:1px solid #111; padding-top:8px; }
    .note { font-size:11px; color:#6b7280; margin-top:14px; text-align:center; }
    @media print {
      body { background:#fff; padding:0; }
      .sheet { border:0; width:auto; padding:0; }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:10px;">
      <img src="${receiptLogoUrl()}" alt="ZarraMarket" style="width:54px;height:54px;object-fit:contain;border-radius:12px;" />
      <div>
        <div class="header-title" style="margin-bottom:2px;">ZarraMarket</div>
        <div style="text-align:center;font-size:12px;color:#4b5563;">Накладная / Чек ${escapeHtml(order.number || "")}</div>
      </div>
    </div>
    <div class="meta-grid">
      <div>
        <div><strong>Дата:</strong> ${escapeHtml(orderDateLabel(order.created_at))}</div>
        <div><strong>Клиент:</strong> ${escapeHtml(order.client_name || "")}</div>
        <div><strong>Тел:</strong> ${escapeHtml(order.client_phone || "")}</div>
        <div><strong>Адрес:</strong> ${escapeHtml(order.address_text || "")}</div>
        ${orderNote(order) ? `<div><strong>Izoh:</strong> ${escapeHtml(orderNote(order))}</div>` : ""}
      </div>
      <div>
        <div><strong>Продавец:</strong> ${escapeHtml(RECEIPT_SELLER_NAME)}</div>
        <div><strong>Оплата:</strong> ${escapeHtml(order.payment_method || "cash")}</div>
        <div><strong>Статус:</strong> Курьерский чек</div>
      </div>
    </div>
    <table>
      <thead>
        <tr>
          <th style="width:36px">№</th>
          <th>Tovar nomi</th>
          <th style="width:100px">1 tovar narxi</th>
          <th style="width:90px">1 tovar ichida</th>
          <th style="width:100px">1 dona/kg narxi</th>
          <th style="width:70px">Jami soni</th>
          <th style="width:110px">Jami summa</th>
        </tr>
      </thead>
      <tbody>${receiptRowsHtml(order)}</tbody>
    </table>
    <div class="summary">
      <div class="sum-row"><span>Товары</span><strong>${escapeHtml(fmt(subtotal))}</strong></div>
      <div class="sum-row"><span>Доставка</span><strong>${escapeHtml(fmt(deliveryFee))}</strong></div>
      <div class="sum-row"><span>Скидка</span><strong>${escapeHtml(fmt(discount))}</strong></div>
      <div class="sum-row total"><span>Итого</span><strong>${escapeHtml(fmt(total))}</strong></div>
    </div>
    <div class="footer">
      <div class="sign">Отпустил</div>
      <div class="sign">Принял</div>
    </div>
    <div class="note">Курьерский чек / печать из панели доставки</div>
  </div>
</body>
</html>`;
};

function ReceiptPreview({ order, onPrint }: { order: any; onPrint: () => void }) {
  return (
    <View style={st.receiptCard}>
      <View style={st.receiptBrandRow}>
        <Image source={zarramarketLogo} style={st.receiptLogo} contentFit="contain" />
        <View style={{ flex: 1 }}>
          <Text style={st.receiptTitle}>ZarraMarket</Text>
          <Text style={st.receiptMeta}>{order.number} • {orderDateLabel(order.created_at)}</Text>
        </View>
      </View>
      <View style={st.receiptMetaGrid}>
        <View style={{ flex: 1 }}>
          <Text style={st.receiptMetaLine}><Text style={st.receiptMetaLabel}>Mijoz:</Text> {order.client_name}</Text>
          <Text style={st.receiptMetaLine}><Text style={st.receiptMetaLabel}>Tel:</Text> {order.client_phone}</Text>
          <Text style={st.receiptMetaLine}><Text style={st.receiptMetaLabel}>Manzil:</Text> {order.address_text}</Text>
          {!!orderNote(order) && (
            <Text style={st.receiptMetaLine}><Text style={st.receiptMetaLabel}>Izoh:</Text> {orderNote(order)}</Text>
          )}
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.receiptMetaLine}><Text style={st.receiptMetaLabel}>Sotuvchi:</Text> {RECEIPT_SELLER_NAME}</Text>
          <Text style={st.receiptMetaLine}><Text style={st.receiptMetaLabel}>Holat:</Text> Kuryer cheki</Text>
        </View>
      </View>
      <View style={st.receiptTable}>
        <View style={[st.receiptRow, st.receiptHeadRow]}>
          <Text style={[st.receiptCell, st.receiptIdx]}>№</Text>
          <Text style={[st.receiptCell, st.receiptName]}>Nomi</Text>
          <Text style={[st.receiptCell, st.receiptPrice]}>1 narx</Text>
          <Text style={[st.receiptCell, st.receiptQty]}>Ichida</Text>
          <Text style={[st.receiptCell, st.receiptPrice]}>1 dona</Text>
          <Text style={[st.receiptCell, st.receiptQty]}>Soni</Text>
          <Text style={[st.receiptCell, st.receiptSum]}>Jami</Text>
        </View>
        {(() => {
          const rows: any[] = [];
          let n = 0;
          (order.items || []).forEach((item: any, idx: number) => {
            n += 1;
            const lineTotal = Number(item.qty || 0) * Number(item.price || 0);
            rows.push(
              <View key={`${item.item_id || item.product_id || idx}-receipt`} style={st.receiptRow}>
                <Text style={[st.receiptCell, st.receiptIdx]}>{n}</Text>
                <Text style={[st.receiptCell, st.receiptName]} numberOfLines={2}>{item.name?.uz || item.name || "Mahsulot"}{item.variation ? ` • ${item.variation}` : ""}</Text>
                <Text style={[st.receiptCell, st.receiptPrice]}>{fmt(item.price || 0)}</Text>
                <Text style={[st.receiptCell, st.receiptQty]}>{itemUnitContents(item)}</Text>
                <Text style={[st.receiptCell, st.receiptPrice]}>{fmt(itemPiecePrice(item))}</Text>
                <Text style={[st.receiptCell, st.receiptQty]}>{item.qty}</Text>
                <Text style={[st.receiptCell, st.receiptSum]}>{fmt(lineTotal)}</Text>
              </View>
            );
            const extraQty = Number(item.extra_qty || 0);
            const extraPay = Number(item.extra_client_price || 0);
            if (extraQty > 0 && extraPay > 0) {
              n += 1;
              rows.push(
                <View key={`${item.item_id || item.product_id || idx}-extra`} style={st.receiptRow}>
                  <Text style={[st.receiptCell, st.receiptIdx]}>{n}</Text>
                  <Text style={[st.receiptCell, st.receiptName]} numberOfLines={2}>
                    {(item.name?.uz || item.name || "Mahsulot") + ` — ortiqcha ${extraQty} kg`}
                  </Text>
                  <Text style={[st.receiptCell, st.receiptPrice]}>{fmt(extraPay)}</Text>
                  <Text style={[st.receiptCell, st.receiptQty]}>1 kg</Text>
                  <Text style={[st.receiptCell, st.receiptPrice]}>{fmt(extraPay)}</Text>
                  <Text style={[st.receiptCell, st.receiptQty]}>{extraQty}</Text>
                  <Text style={[st.receiptCell, st.receiptSum]}>{fmt(extraPay)}</Text>
                </View>
              );
            }
          });
          return rows;
        })()}
      </View>
      <View style={st.receiptSummaryBox}>
        <View style={st.receiptSummaryRow}><Text style={st.receiptSummaryLabel}>Tovarlar</Text><Text style={st.receiptSummaryValue}>{fmt(order.subtotal || 0)}</Text></View>
        <View style={st.receiptSummaryRow}><Text style={st.receiptSummaryLabel}>Yetkazib berish</Text><Text style={st.receiptSummaryValue}>{fmt(order.delivery_fee || 0)}</Text></View>
        <View style={st.receiptSummaryRow}><Text style={st.receiptSummaryLabel}>Chegirma</Text><Text style={st.receiptSummaryValue}>{fmt(order.discount || 0)}</Text></View>
        <View style={[st.receiptSummaryRow, st.receiptSummaryRowTotal]}><Text style={st.receiptSummaryTotalLabel}>Jami</Text><Text style={st.receiptSummaryTotalValue}>{fmt(order.total || 0)}</Text></View>
      </View>
      <View style={st.receiptFooterRow}>
        <Text style={st.receiptFooterLine}>Topshirdi</Text>
        <Text style={st.receiptFooterLine}>Qabul qildi</Text>
      </View>
      <Pressable testID={`courier-print-${order.id}`} style={st.printBtn} onPress={onPrint}>
        <Ionicons name="print-outline" size={16} color="#fff" />
        <Text style={st.printBtnTxt}>Chekni print qilish</Text>
      </Pressable>
    </View>
  );
}

export default function Courier() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { logout, user } = useAuth();
  const isHub = isAdminCourierUser(user);
  const [stats, setStats] = useState<any>(null);
  const [available, setAvailable] = useState<any[]>([]);
  const [released, setReleased] = useState<any[]>([]);
  const [mine, setMine] = useState<any[]>([]);
  const [online, setOnline] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [finalizingOrder, setFinalizingOrder] = useState<any | null>(null);
  const [finalizeMap, setFinalizeMap] = useState<FinalizeMap>({});
  const [savingFinalize, setSavingFinalize] = useState(false);
  const [finalizeError, setFinalizeError] = useState("");
  const [hubBusy, setHubBusy] = useState<string | null>(null);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  // Admin kuryer bo'limlari. null = server bu ro'yxatni yubormayapti
  const [hubTab, setHubTab] = useState<HubTab>("new");
  const [hubExtra, setHubExtra] = useState<{ taken: any[] | null; history: any[] | null }>({ taken: null, history: null });
  const [mapOrderId, setMapOrderId] = useState<string | null>(null);
  const [courierTab, setCourierTab] = useState<CourierTab>("new");

  const load = useCallback(async () => {
    const tasks: Promise<any>[] = [
      api("/courier/stats")
        .then((s) => { setStats(s); setOnline(!!s?.online); })
        .catch(() => {}),
    ];
    if (isHub) {
      tasks.push(
        api("/courier/hub-queue")
          .then((data) => {
            setAvailable(data?.waiting || []);
            setReleased(data?.released || []);
            setHubExtra({ taken: data?.taken ?? null, history: data?.history ?? null });
          })
          .catch(() =>
            api("/courier/available")
              .then(setAvailable)
              .catch(() => {})
          )
      );
      setMine([]);
    } else {
      tasks.push(api("/courier/available").then(setAvailable).catch(() => {}));
      tasks.push(api("/courier/my").then(setMine).catch(() => {}));
      setReleased([]);
    }
    await Promise.all(tasks);
  }, [isHub]);

  useFocusEffect(useCallback(() => {
    load();
    const iv = setInterval(load, 30000);
    return () => clearInterval(iv);
  }, [load]));

  const toggle = async (v: boolean) => {
    setOnline(v);
    await api("/courier/toggle", { method: "POST", body: { online: v } }).catch(() => {});
    if (v) {
      // Send an immediate GPS ping the moment the courier goes online, so
      // the admin map isn't stuck on a stale/registration-time location.
      getCurrentLocation()
        .then((loc) => api("/users/me/location", { method: "PUT", body: loc }))
        .catch(() => {});
    }
  };

  // While online, periodically report GPS position so the admin's live map
  // shows where each courier actually is right now, not just at signup.
  useEffect(() => {
    if (!online) return;
    const report = () => {
      getCurrentLocation()
        .then((loc) => api("/users/me/location", { method: "PUT", body: loc }))
        .catch(() => {});
    };
    report();
    const iv = setInterval(report, 30000);
    return () => clearInterval(iv);
  }, [online]);

  const accept = async (oid: string) => {
    try {
      await api(`/courier/orders/${oid}/accept`, { method: "POST" });
      setCourierTab("active");
    } catch (e: any) {
      Alert.alert("Xatolik", e?.message || "Qabul qilib bo'lmadi");
    }
    load();
  };

  const hubCheck = async (order: any, opts?: { silent?: boolean }) => {
    if (!order?.id) return;
    if (!opts?.silent && hubBusy) return;
    if (!opts?.silent) setHubBusy(order.id);
    try {
      await api(`/courier/orders/${order.id}/hub-check`, { method: "POST" });
      setAvailable((prev) => (prev || []).filter((x: any) => x.id !== order.id));
      setReleased((prev) => {
        const exists = (prev || []).some((x: any) => x.id === order.id);
        return exists
          ? prev
          : [...(prev || []), { ...order, admin_courier_checked_at: new Date().toISOString() }];
      });
      if (!opts?.silent) {
        printReceipt(order);
        await load();
      }
    } catch (e: any) {
      if (!opts?.silent) {
        const msg = e?.message || "Hub-check muvaffaqiyatsiz";
        if (Platform.OS === "web" && typeof window !== "undefined") window.alert(msg);
        else Alert.alert("Xatolik", msg);
        await load();
      } else {
        throw e;
      }
    } finally {
      if (!opts?.silent) setHubBusy(null);
    }
  };

  /** Guruhdagi barcha do'konlarni bir marta hub-check + bitta umumiy chek */
  const hubCheckGroup = async (g: any) => {
    if (!g?.parts?.length || hubBusy) return;
    setHubBusy(g.key);
    try {
      for (const o of g.parts) {
        await hubCheck(o, { silent: true });
      }
      const merged = mergeGroupOrders(g.parts);
      printReceipt(merged);
      await load();
    } catch (e: any) {
      const msg = e?.message || "Hub-check muvaffaqiyatsiz";
      if (Platform.OS === "web" && typeof window !== "undefined") window.alert(msg);
      else Alert.alert("Xatolik", msg);
      await load();
    } finally {
      setHubBusy(null);
    }
  };

  const cancelTakenOrder = async (oid: string) => {
    try {
      const ok =
        Platform.OS === "web"
          ? typeof window !== "undefined"
            ? window.confirm(
                "Buyurtmani bekor qilmoqchimisiz? Statistika yangilanadi, boshqa kuryer olishi mumkin bo'ladi."
              )
            : true
          : await new Promise<boolean>((resolve) => {
              Alert.alert(
                "Tasdiqlash",
                "Buyurtmani bekor qilmoqchimisiz? Statistika yangilanadi.",
                [
                  { text: "Yo'q", style: "cancel", onPress: () => resolve(false) },
                  { text: "Ha", style: "destructive", onPress: () => resolve(true) },
                ],
                { cancelable: true }
              );
            });
      if (!ok) return;
      await api(`/courier/orders/${oid}/cancel`, { method: "POST" });
      await load();
      if (Platform.OS === "web" && typeof window !== "undefined") {
        // web: minor feedback
      }
    } catch (e: any) {
      const msg = e?.message || "Bekor qilib bo'lmadi";
      if (Platform.OS === "web") {
        if (typeof window !== "undefined") window.alert(msg);
      } else {
        Alert.alert("Xatolik", msg);
      }
    }
  };

  const openFinalizeModal = (order: any) => {
    const initial: FinalizeMap = {};
    (order.items || []).forEach((item: any, idx: number) => {
      initial[idx] = item.delivery_status === "returned" ? "returned" : "delivered";
    });
    setFinalizeMap(initial);
    setFinalizeError("");
    setFinalizingOrder(order);
  };

  const closeFinalizeModal = () => {
    if (savingFinalize) return;
    setFinalizingOrder(null);
    setFinalizeMap({});
    setFinalizeError("");
  };

  const toggleItemReturn = (idx: number) => {
    setFinalizeMap((prev) => ({
      ...prev,
      [idx]: prev[idx] === "returned" ? "delivered" : "returned",
    }));
  };

  const submitFinalize = async (forceAllDelivered = false) => {
    if (!finalizingOrder) return;
    const items = (finalizingOrder.items || []).map((_: any, idx: number) => ({
      index: idx,
      action: forceAllDelivered ? "delivered" : (finalizeMap[idx] || "delivered"),
    }));

    setSavingFinalize(true);
    setFinalizeError("");
    try {
      await api(`/courier/orders/${finalizingOrder.id}/complete`, { method: "POST", body: { items } });
      setSavingFinalize(false);
      setFinalizingOrder(null);
      setFinalizeMap({});
      setFinalizeError("");
      load();
      return;
    } catch (e: any) {
      setFinalizeError(e.message || "Saqlashda xatolik yuz berdi");
    }
    setSavingFinalize(false);
  };

  const active = mine.filter((o) => {
    const s = String(o?.status || "");
    return s === "courier" || s === "packing" || s === "confirmed";
  });
  const historyMine = mine.filter((o) => {
    const s = String(o?.status || "");
    return s === "delivered" || s === "cancelled";
  });

  const courierLists = useMemo(
    () => ({
      new: available || [],
      active,
      history: historyMine,
    }),
    [available, active, historyMine]
  );

  const courierGroups = useMemo(
    () => ({
      new: groupOrdersList(courierLists.new),
      active: groupOrdersList(courierLists.active),
      history: groupOrdersList(courierLists.history),
    }),
    [courierLists]
  );

  const courierTabs: { key: CourierTab; label: string; empty: string }[] = [
    { key: "new", label: "Yangi buyurtmalar", empty: "Hozircha yangi taklif yo'q (admin kuryer chek chiqargach chiqadi)" },
    { key: "active", label: "Yetkazilmoqda", empty: "Aktiv yetkazish yo'q" },
    { key: "history", label: "Tarix", empty: "Hali yetkazishlar yo'q" },
  ];

  const printReceipt = (order: any) => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const printWindow = window.open("", "_blank", "width=920,height=1100");
    if (!printWindow) return;
    printWindow.document.open();
    printWindow.document.write(buildReceiptHtml(order));
    printWindow.document.close();
    printWindow.focus();
    // Logotip yuklanib bo'lgach print qilinadi
    let printed = false;
    const doPrint = () => {
      if (printed) return;
      printed = true;
      printWindow.print();
    };
    const logo = printWindow.document.querySelector("img");
    if (logo && !logo.complete) {
      logo.onload = logo.onerror = () => setTimeout(doPrint, 100);
      setTimeout(doPrint, 3000);
    } else {
      setTimeout(doPrint, 300);
    }
  };

  /** Kuryer joyidan → mijoz manzili (sodda marshrut) */
  const openRouteToClient = async (o: any) => {
    const destLat = o?.address_lat;
    const destLng = o?.address_lng;
    if (destLat == null || destLng == null) {
      Alert.alert("Xatolik", "Manzil koordinatasi yo'q");
      return;
    }
    try {
      const loc = await getCurrentLocation();
      if (loc?.lat != null && loc?.lng != null) {
        const url = `https://www.google.com/maps/dir/?api=1&origin=${loc.lat},${loc.lng}&destination=${destLat},${destLng}&travelmode=driving`;
        Linking.openURL(url);
        return;
      }
    } catch {}
    Linking.openURL(pointUrl({ lat: destLat, lng: destLng }));
  };
  const openRoute = (o: any) => openRouteToClient(o);
  const openShop = (o: any) => Linking.openURL(pointUrl({ lat: o.shop_lat, lng: o.shop_lng }));
  const openDest = (o: any) => openRouteToClient(o);

  const finalizeCounts = useMemo(() => {
    const items = finalizingOrder?.items || [];
    let delivered = 0;
    let returned = 0;
    items.forEach((_: any, idx: number) => {
      if ((finalizeMap[idx] || "delivered") === "returned") returned += 1;
      else delivered += 1;
    });
    return { delivered, returned };
  }, [finalizeMap, finalizingOrder]);

  // Har bir buyurtma faqat bitta bo'limga tushadi
  const hubLists = useMemo(() => {
    const map = new Map<string, { order: any; tab: HubTab }>();
    const add = (list: any[], source: HubTab) =>
      (list || []).forEach((order: any) => {
        const done = order.status === "delivered" || order.status === "cancelled";
        map.set(order.id, { order, tab: done ? "history" : source });
      });
    add(available, "new");
    add(released, "confirmed");
    add(hubExtra.taken || [], "confirmed");
    add(hubExtra.history || [], "history");
    const result: Record<HubTab, any[]> = { new: [], confirmed: [], history: [] };
    map.forEach(({ order, tab }) => result[tab].push(order));
    return result;
  }, [available, released, hubExtra]);

  const hubGroups = useMemo(
    () => ({
      new: groupOrdersList(hubLists.new),
      confirmed: groupOrdersList(hubLists.confirmed),
      history: groupOrdersList(hubLists.history),
    }),
    [hubLists]
  );

  const ItemLines = ({ items, compact = false }: { items: any[]; compact?: boolean }) => (
    <View style={{ marginTop: S.sm, gap: 6 }}>
      {items.map((item: any, idx: number) => (
        <View key={`${item.item_id || item.product_id || idx}-${idx}`} style={[st.itemLine, compact && { paddingVertical: 6 }]}> 
          <View style={{ flex: 1 }}>
            <Text style={st.itemName} numberOfLines={2}>{item.name?.uz || item.name || "Mahsulot"}{item.variation ? ` • ${item.variation}` : ""}</Text>
            <Text style={st.itemMeta}>{item.qty}{String(item.sale_mode || item.unit_type || "") === "kg" ? " kg" : ""} × {fmt(item.price || 0)}</Text>
            {!!item.extra_qty && Number(item.extra_client_price) > 0 && (
              <Text style={[st.itemMeta, { color: C.brandDark, fontWeight: "700" }]}>
                + Ortiqcha {item.extra_qty} kg: {fmt(item.extra_client_price)}
              </Text>
            )}
          </View>
          {item.delivery_status === "returned" && (
            <View style={st.returnBadge}>
              <Text style={st.returnBadgeTxt}>Qaytgan</Text>
            </View>
          )}
        </View>
      ))}
    </View>
  );

  // Buyurtmani olgan kuryer va uning xaritadagi joylashuvi
  const renderCourier = (o: any) => {
    const name = o.courier?.name || o.courier_name;
    const phone = o.courier?.phone || o.courier_phone;
    const finished = o.status === "delivered" || o.status === "cancelled";
    if (!name && !phone) {
      if (finished) return null;
      return <Text style={st.meta}>{o.status === "courier" ? "Kuryer olgan (ismi yuborilmagan)" : "Oddiy kuryer hali olmagan — kutilyapti"}</Text>;
    }
    const lat = Number(o.courier?.lat);
    const lng = Number(o.courier?.lng);
    const hasPoint = o.courier?.lat != null && o.courier?.lng != null && Number.isFinite(lat) && Number.isFinite(lng);
    const mapOpen = mapOrderId === o.id;
    return (
      <View style={st.courierBox}>
        <Text style={st.courierName}>Kuryer: {name || "Noma'lum"}</Text>
        {!!phone && <Text style={st.courierPhone} onPress={() => Linking.openURL(`tel:${phone}`)}>{phone}</Text>}
        {!finished && !hasPoint && <Text style={st.resetInfo}>Kuryer joylashuvi hali yo'q</Text>}
        {!finished && hasPoint && (
          <>
            {!!o.courier.location_updated_at && <Text style={st.resetInfo}>Joylashuv yangilangan: {orderDateLabel(o.courier.location_updated_at)}</Text>}
            <Pressable
              style={[st.btn, { marginTop: S.sm }]}
              onPress={() => (Platform.OS === "web" ? setMapOrderId(mapOpen ? null : o.id) : Linking.openURL(pointUrl({ lat, lng })))}
            >
              <Text style={st.btnTxt}>{mapOpen ? "Xaritani yopish" : "Xaritada kuzatish"}</Text>
            </Pressable>
            {mapOpen && Platform.OS === "web" && React.createElement("iframe", {
              title: "Kuryer joylashuvi",
              src: `https://www.openstreetmap.org/export/embed.html?bbox=${lng - 0.01},${lat - 0.006},${lng + 0.01},${lat + 0.006}&layer=mapnik&marker=${lat},${lng}`,
              style: { width: "100%", height: 280, border: 0, borderRadius: 10, marginTop: 8 },
            })}
          </>
        )}
      </View>
    );
  };

  const renderHubOrder = (o: any, i: number) => (
    <Animated.View key={o.id} entering={hubTab === "new" && i < 6 ? FadeInDown.delay(i * 40).springify() : undefined} style={st.card}>
      <Text style={st.orderNum}>{o.number} • {fmt(o.total)}</Text>
      {hubTab === "new" && (
        <View style={st.routeRow}>
          <View style={st.routeDot} />
          <Text style={st.meta}>A: {o.shop_name} (sotuvchi)</Text>
        </View>
      )}
      <View style={st.routeRow}>
        <View style={[st.routeDot, { backgroundColor: C.error }]} />
        <Text style={st.meta}>B: {o.address_text}</Text>
      </View>
      <Text style={st.meta}>👤 {o.client_name} • {o.client_phone}</Text>
      {hubTab !== "new" && !!o.admin_courier_checked_at && (
        <Text style={st.okTxt}>✓ Tasdiqlangan: {orderDateLabel(o.admin_courier_checked_at)}</Text>
      )}
      {hubTab === "history" && (
        <Text style={[st.okTxt, o.status === "cancelled" && { color: C.error }]}>
          {o.status === "cancelled" ? "Bekor qilingan" : "✓ Yetkazildi"}
          {o.delivered_at ? `: ${orderDateLabel(o.delivered_at)}` : ""}
        </Text>
      )}
      {hubTab !== "new" && renderCourier(o)}
      <Text style={st.itemHeader}>Mahsulotlar</Text>
      <ItemLines items={o.items || []} compact />
      {expandedCardId === o.id ? (
        <ReceiptPreview order={o} onPrint={() => printReceipt(o)} />
      ) : (
        <Pressable onPress={() => setExpandedCardId(o.id)} style={{ marginTop: 8, paddingVertical: 8 }}>
          <Text style={{ color: C.brandDark, fontWeight: "800", fontSize: 12 }}>Chekni korish / ochish</Text>
        </Pressable>
      )}
      {hubTab === "new" && (
        <Pressable
          testID={`admin-courier-hub-check-${o.id}`}
          disabled={!!hubBusy}
          style={[st.btn, { marginTop: S.md, backgroundColor: C.success, opacity: hubBusy ? 0.7 : 1, flexDirection: "row", gap: 8 }]}
          onPress={() => hubCheck(o)}
        >
          {hubBusy === o.id && <ActivityIndicator color="#fff" size="small" />}
          <Text style={st.btnTxt}>{hubBusy === o.id ? "Yuborilmoqda..." : "Qabul + chek + kuryerga"}</Text>
        </Pressable>
      )}
    </Animated.View>
  );

  const renderHubGroup = (g: any, i: number) => {
    const merged = mergeGroupOrders(g.parts);
    const expanded = expandedCardId === g.key;
    const busy = hubBusy === g.key;
    return (
      <Animated.View
        key={g.key}
        entering={hubTab === "new" && i < 6 ? FadeInDown.delay(i * 40).springify() : undefined}
        style={st.card}
      >
        <Text style={st.orderNum}>
          {g.baseNumber}
          {g.parts.length > 1 ? ` • ${g.parts.length} ta do'kon` : ""} • {fmt(g.total)}
        </Text>
        <Text style={st.meta}>B: {g.head.address_text}</Text>
        <Text style={st.meta}>
          👤 {g.head.client_name} • {g.head.client_phone}
        </Text>
        {g.parts.map((o: any) => (
          <View
            key={o.id}
            style={{ marginTop: S.sm, paddingTop: S.sm, borderTopWidth: 1, borderTopColor: C.border }}
          >
            <Text style={{ fontWeight: "900", fontSize: 13, color: C.onSurface }}>
              🏪 {o.shop_name || "Do'kon"} ({o.number}) • {fmt(o.total || 0)}
            </Text>
            <ItemLines items={o.items || []} compact />
            {hubTab !== "new" && !!o.admin_courier_checked_at && (
              <Text style={st.okTxt}>
                ✓ Hub-check: {new Date(o.admin_courier_checked_at).toLocaleString()}
              </Text>
            )}
            {hubTab !== "new" && renderCourier(o)}
          </View>
        ))}
        {hubTab === "new" && (
          <Pressable
            testID={`admin-courier-hub-check-group-${g.key}`}
            style={[st.btn, { marginTop: S.md }, busy && { opacity: 0.6 }]}
            disabled={!!hubBusy}
            onPress={() => hubCheckGroup(g)}
          >
            <Text style={st.btnTxt}>
              {busy ? "Chek chiqarilmoqda..." : "Chek chiqarish / Hub-check (hammasi)"}
            </Text>
          </Pressable>
        )}
        {expanded ? (
          <ReceiptPreview order={merged} onPrint={() => printReceipt(merged)} />
        ) : (
          <Pressable
            onPress={() => setExpandedCardId(g.key)}
            style={{ marginTop: 8, paddingVertical: 8 }}
          >
            <Text style={{ color: C.brandDark, fontWeight: "800", fontSize: 12 }}>
              Umumiy chekni ko'rish / ochish
            </Text>
          </Pressable>
        )}
      </Animated.View>
    );
  };

    const hubTabs: { key: HubTab; label: string; empty: string }[] = [
    { key: "new", label: "Yangi buyurtmalar", empty: "Hozircha yangi buyurtma yo'q" },
    { key: "confirmed", label: "Tasdiqlangan", empty: "Tasdiqlangan buyurtma yo'q" },
    { key: "history", label: "Tarix", empty: hubExtra.history === null ? "Tarix ma'lumoti serverdan hali kelmayapti" : "Tarix bo'sh" },
  ];

  return (
    <View style={[st.root, { paddingTop: insets.top }]}> 
      <LinearGradient colors={[C.inverse, "#064E3B"]} style={st.header}>
        <Pressable testID="courier-logout-button" onPress={() => setConfirmLogout(true)} style={st.backBtn}>
          <Ionicons name="log-out-outline" size={20} color="#fff" />
        </Pressable>
        <Text style={st.headerTitle}>{isHub ? "Admin kuryer (hub)" : "Kuryer rejimi"}</Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={{ color: online ? C.brand : "rgba(255,255,255,0.5)", fontWeight: "800", fontSize: 12 }}>{online ? "Onlayn" : "Offlayn"}</Text>
          <Switch testID="courier-online-toggle" value={online} onValueChange={toggle} trackColor={{ true: C.brand, false: "#4B5563" }} thumbColor="#fff" />
        </View>
      </LinearGradient>

      {confirmLogout && (
        <View style={st.confirmBar}>
          <Text style={st.confirmTxt}>Hisobdan chiqmoqchimisiz?</Text>
          <View style={{ flexDirection: "row", gap: S.sm }}>
            <Pressable testID="courier-logout-confirm" style={[st.miniBtn, { backgroundColor: C.error }]} onPress={logout}>
              <Text style={st.miniBtnTxt}>Ha, chiqish</Text>
            </Pressable>
            <Pressable testID="courier-logout-cancel" style={[st.miniBtn, { backgroundColor: C.tertiary }]} onPress={() => setConfirmLogout(false)}>
              <Text style={[st.miniBtnTxt, { color: C.onSurface }]}>Bekor qilish</Text>
            </Pressable>
          </View>
        </View>
      )}

      <ScrollView contentContainerStyle={{ padding: S.lg, maxWidth: 800, width: "100%", alignSelf: "center", paddingBottom: S.xxl }}>
        {stats && (
          <>
            <View style={st.statRow}>
              <View style={st.statCard}>
                <Text style={st.statVal}>{stats.active_count || 0}</Text>
                <Text style={st.statLabel}>Aktiv buyurtmalar</Text>
              </View>
              <View style={st.statCard}>
                <Text style={st.statVal}>{fmt(stats.active_total || 0)}</Text>
                <Text style={st.statLabel}>Aktiv buyurtmalar summasi</Text>
              </View>
              <View style={st.statCard}>
                <Text style={st.statVal}>{stats.today_taken_count || 0}</Text>
                <Text style={st.statLabel}>Bugun olingan buyurtmalar</Text>
              </View>
            </View>

            <View style={[st.statRow, { marginTop: S.md }]}> 
              <View style={st.statCard}>
                <Text style={st.statVal}>{fmt(stats.today_taken_total || 0)}</Text>
                <Text style={st.statLabel}>Bugun olingan summasi</Text>
              </View>
              <View style={st.statCard}>
                <Text style={st.statVal}>{stats.today_deliveries || 0}</Text>
                <Text style={st.statLabel}>Bugun yetkazildi</Text>
              </View>
              <View style={st.statCard}>
                <Text style={st.statVal}>{fmt(stats.earnings || 0)}</Text>
                <Text style={st.statLabel}>Jami daromad</Text>
              </View>
            </View>
          </>
        )}
        {stats?.zone && <Text style={st.zone}>📍 Zona: {stats.zone}</Text>}
        {stats?.stats_reset_at && <Text style={st.resetInfo}>Statistika admin tomonidan yangilangan: {new Date(stats.stats_reset_at).toLocaleString()}</Text>}

        {isHub ? (
          <>
            <View style={st.tabs}>
              {hubTabs.map((t) => {
                const selected = hubTab === t.key;
                const unknown = t.key === "history" && hubExtra.history === null && hubGroups.history.length === 0;
                return (
                  <Pressable key={t.key} testID={`hub-tab-${t.key}`} style={[st.tab, selected && st.tabActive]} onPress={() => setHubTab(t.key)}>
                    <Text style={[st.tabCount, selected && { color: "#fff" }]}>{unknown ? "—" : hubGroups[t.key].length}</Text>
                    <Text style={[st.tabLabel, selected && { color: "#fff" }]}>{t.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            {hubTab === "new" && <Text style={[st.empty, { marginBottom: S.sm }]}>Chek chiqaring, keyin buyurtma oddiy kuryerlarga ochiladi.</Text>}
            {hubTab === "confirmed" && hubExtra.taken === null && (
              <Text style={[st.empty, { marginBottom: S.sm }]}>Diqqat: kuryer olgan buyurtmalar serverdan hali kelmayapti.</Text>
            )}
            {hubGroups[hubTab].length === 0 && <Text style={st.empty}>{hubTabs.find((t) => t.key === hubTab)?.empty}</Text>}
            {hubGroups[hubTab].map((g, i) => renderHubGroup(g, i))}
          </>
        ) : (
          <>
            {/* Oddiy kuryer: 3 sahifa */}
            <View style={st.tabs}>
              {courierTabs.map((t) => {
                const selected = courierTab === t.key;
                return (
                  <Pressable
                    key={t.key}
                    testID={`courier-tab-${t.key}`}
                    style={[st.tab, selected && st.tabActive]}
                    onPress={() => setCourierTab(t.key)}
                  >
                    <Text style={[st.tabCount, selected && { color: "#fff" }]}>
                      {courierGroups[t.key].length}
                    </Text>
                    <Text style={[st.tabLabel, selected && { color: "#fff" }]}>{t.label}</Text>
                  </Pressable>
                );
              })}
            </View>

            {/* ——— YANGI BUYURTMALAR ——— */}
            {courierTab === "new" && (
              <>
                {!online && (
                  <Text style={[st.empty, { marginBottom: S.sm }]}>
                    Takliflarni ko'rish uchun Onlayn rejimga o'ting
                  </Text>
                )}
                {online && courierGroups.new.length === 0 && (
                  <Text style={st.empty}>{courierTabs[0].empty}</Text>
                )}
                {online &&
                  courierGroups.new.map((g, i) => (
                    <Animated.View
                      key={g.key}
                      entering={i < 6 ? FadeInDown.delay(i * 40).springify() : undefined}
                      style={st.card}
                    >
                      <Text style={st.orderNum}>
                        {g.baseNumber}
                        {g.parts.length > 1 ? ` • ${g.parts.length} ta do'kon` : ""}
                      </Text>
                      <Text style={[st.meta, { fontWeight: "800", color: C.brandDark }]}>
                        Jami: {fmt(g.total)}
                      </Text>
                      <View style={st.routeRow}>
                        <View style={[st.routeDot, { backgroundColor: C.error }]} />
                        <Text style={st.meta}>B: {g.head.address_text}</Text>
                      </View>
                      {g.head.location_approx && (
                        <Text style={st.approxTxt}>
                          ⚠️ Yetkazish nuqtasi taxminiy (haridor GPS kiritmagan)
                        </Text>
                      )}
                      {g.parts.map((o: any) => (
                        <View
                          key={o.id}
                          style={{
                            marginTop: S.sm,
                            paddingTop: S.sm,
                            borderTopWidth: 1,
                            borderTopColor: C.border,
                          }}
                        >
                          <Text style={{ fontWeight: "900", color: C.onSurface, fontSize: 13 }}>
                            🏪 {o.shop_name || "Do'kon"}
                            {o.number ? ` (${o.number})` : ""} • {fmt(o.total || 0)}
                          </Text>
                          <Text style={st.itemHeader}>Mahsulotlar</Text>
                          <ItemLines items={o.items || []} compact />
                          <View
                            style={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              marginTop: S.sm,
                              gap: S.sm,
                            }}
                          >
                            <Text style={{ fontWeight: "900", color: C.brandDark }}>
                              Haq: {fmt(o.delivery_fee || 15000)}
                            </Text>
                            <Pressable
                              testID={`courier-accept-${o.id}`}
                              style={st.btn}
                              onPress={() => accept(o.id)}
                            >
                              <Text style={st.btnTxt}>Qabul qilish</Text>
                            </Pressable>
                          </View>
                        </View>
                      ))}
                      <Pressable
                        testID={`courier-map-group-${g.key}`}
                        style={[st.btn, { marginTop: S.md, backgroundColor: C.inverse, flexDirection: "row", justifyContent: "center", gap: 6 }]}
                        onPress={() => openRouteToClient(g.head)}
                      >
                        <Ionicons name="navigate" size={16} color="#fff" />
                        <Text style={st.btnTxt}>Marshrut (men → mijoz)</Text>
                      </Pressable>
                    </Animated.View>
                  ))}
              </>
            )}

            {/* ——— YETKAZIB BORAYOTGAN ——— */}
            {courierTab === "active" && (
              <>
                {courierGroups.active.length === 0 && (
                  <Text style={st.empty}>{courierTabs[1].empty}</Text>
                )}
                {courierGroups.active.map((g) => (
                  <View
                    key={g.key}
                    style={[st.card, { borderColor: C.brandDark, borderWidth: 1.5 }]}
                  >
                    <Text style={st.orderNum}>
                      {g.baseNumber}
                      {g.parts.length > 1 ? ` • ${g.parts.length} ta do'kon` : ""} • {fmt(g.total)}
                    </Text>
                    <Text style={st.meta}>
                      👤 {g.head.client_name} • {g.head.client_phone}
                    </Text>
                    <View style={st.routeRow}>
                      <View style={[st.routeDot, { backgroundColor: C.error }]} />
                      <Text style={st.meta}>B: {g.head.address_text}</Text>
                    </View>
                    {g.head.location_approx && (
                      <Text style={st.approxTxt}>
                        ⚠️ Yetkazish nuqtasi taxminiy (haridor GPS kiritmagan)
                      </Text>
                    )}
                    {g.parts.map((o: any) => (
                      <View
                        key={o.id}
                        style={{
                          marginTop: S.sm,
                          paddingTop: S.sm,
                          borderTopWidth: 1,
                          borderTopColor: C.border,
                        }}
                      >
                        <Text style={{ fontWeight: "900", fontSize: 13, color: C.onSurface }}>
                          🏪 {o.shop_name || "Do'kon"}
                          {o.number ? ` (${o.number})` : ""} • {fmt(o.total || 0)}
                        </Text>
                        <Text style={st.itemHeader}>Mahsulotlar</Text>
                        <ItemLines items={o.items || []} compact />
                        {expandedCardId === o.id ? (
                          <ReceiptPreview order={o} onPrint={() => printReceipt(o)} />
                        ) : (
                          <Pressable
                            onPress={() => setExpandedCardId(o.id)}
                            style={{ marginTop: 8, paddingVertical: 8 }}
                          >
                            <Text style={{ color: C.brandDark, fontWeight: "800", fontSize: 12 }}>
                              Chekni korish / ochish
                            </Text>
                          </Pressable>
                        )}
                        <View
                          style={{
                            flexDirection: "row",
                            gap: S.sm,
                            marginTop: S.sm,
                            flexWrap: "wrap",
                          }}
                        >
                          <Pressable
                            testID={`courier-delivered-${o.id}`}
                            style={[st.btn, { flex: 1, backgroundColor: C.success }]}
                            onPress={() => openFinalizeModal(o)}
                          >
                            <Text style={st.btnTxt}>Yetkazdim ✓</Text>
                          </Pressable>
                          {o.can_cancel_courier && (
                            <Pressable
                              testID={`courier-cancel-${o.id}`}
                              style={[st.btn, { flexBasis: "100%", backgroundColor: C.error }]}
                              onPress={() => cancelTakenOrder(o.id)}
                            >
                              <Text style={st.btnTxt}>Qabulni bekor qilish</Text>
                            </Pressable>
                          )}
                        </View>
                      </View>
                    ))}
                    <Pressable
                      testID={`courier-map-${g.key}`}
                      style={[
                        st.btn,
                        {
                          marginTop: S.md,
                          backgroundColor: C.inverse,
                          flexDirection: "row",
                          justifyContent: "center",
                          gap: 6,
                        },
                      ]}
                      onPress={() => openRouteToClient(g.head)}
                    >
                      <Ionicons name="navigate" size={16} color="#fff" />
                      <Text style={st.btnTxt}>Marshrut (men → mijoz)</Text>
                    </Pressable>
                  </View>
                ))}
              </>
            )}

            {/* ——— TARIX ——— */}
            {courierTab === "history" && (
              <>
                {courierGroups.history.length === 0 && (
                  <Text style={st.empty}>{courierTabs[2].empty}</Text>
                )}
                {courierGroups.history.map((g) => {
                  const expanded = expandedHistoryId === g.key;
                  const isCancelled = g.parts.every((o: any) => String(o.status) === "cancelled");
                  const itemsCount = g.parts.reduce(
                    (s: number, o: any) => s + ((o.items || []).length || 0),
                    0
                  );
                  return (
                    <View key={g.key} style={[st.card, { opacity: 0.95 }]}>
                      <Pressable
                        onPress={() => setExpandedHistoryId(expanded ? null : g.key)}
                        style={{ flexDirection: "row", alignItems: "center", gap: 8 }}
                      >
                        <View style={{ flex: 1 }}>
                          <View
                            style={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              gap: S.sm,
                              alignItems: "center",
                            }}
                          >
                            <Text style={st.orderNum}>
                              {g.baseNumber}
                              {g.parts.length > 1 ? ` • ${g.parts.length} do'kon` : ""}
                            </Text>
                            <Text
                              style={{
                                color: isCancelled ? C.error : C.success,
                                fontWeight: "800",
                                fontSize: 12,
                              }}
                            >
                              {isCancelled ? "Bekor" : "✓ Yetkazildi"}
                            </Text>
                          </View>
                          <Text style={st.meta} numberOfLines={expanded ? 4 : 1}>
                            {g.head.address_text}
                          </Text>
                          {!expanded && (
                            <Text
                              style={[
                                st.meta,
                                { fontWeight: "800", color: C.brandDark, marginTop: 4 },
                              ]}
                            >
                              {fmt(g.total)}
                              {itemsCount ? ` • ${itemsCount} ta mahsulot` : ""}
                            </Text>
                          )}
                        </View>
                        <Ionicons
                          name={expanded ? "chevron-up" : "chevron-down"}
                          size={20}
                          color={C.muted}
                        />
                      </Pressable>
                      {expanded && (
                        <View style={{ marginTop: S.sm }}>
                          {g.parts.map((o: any) => (
                            <View
                              key={o.id}
                              style={{
                                marginTop: S.sm,
                                paddingTop: S.sm,
                                borderTopWidth: 1,
                                borderTopColor: C.border,
                              }}
                            >
                              <Text style={{ fontWeight: "800", fontSize: 13 }}>
                                🏪 {o.shop_name || "Do'kon"} ({o.number}) • {fmt(o.total || 0)}
                              </Text>
                              {!!o.returned_items_count && (
                                <Text style={st.returnSummary}>
                                  Qaytgan: {o.returned_items_count} ta
                                </Text>
                              )}
                              <ItemLines items={o.items || []} compact />
                            </View>
                          ))}
                          <Text
                            style={[
                              st.meta,
                              { fontWeight: "800", color: C.brandDark, marginTop: 6 },
                            ]}
                          >
                            Jami: {fmt(g.total)}
                          </Text>
                        </View>
                      )}
                    </View>
                  );
                })}
              </>
            )}
          </>
        )}

      </ScrollView>

      <Modal visible={!!finalizingOrder} transparent animationType="slide" onRequestClose={closeFinalizeModal}>
        <View style={st.modalBackdrop}>
          <View style={st.modalCard}>
            <View style={st.modalHeader}>
              <View style={{ flex: 1 }}>
                <Text style={st.modalTitle}>Yetkazilgan mahsulotlar</Text>
                <Text style={st.modalSub}>{finalizingOrder?.number}</Text>
              </View>
              <Pressable onPress={closeFinalizeModal} style={st.closeBtn}>
                <Ionicons name="close" size={18} color={C.onSurface} />
              </Pressable>
            </View>

            <ScrollView style={{ maxHeight: 340 }} contentContainerStyle={{ gap: 8, paddingBottom: 6 }}>
              {(finalizingOrder?.items || []).map((item: any, idx: number) => {
                const returned = (finalizeMap[idx] || "delivered") === "returned";
                return (
                  <View key={`${item.item_id || item.product_id || idx}-${idx}`} style={st.modalItemRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={st.modalItemName}>{item.name?.uz || item.name || "Mahsulot"}{item.variation ? ` • ${item.variation}` : ""}</Text>
                      <Text style={st.modalItemMeta}>{item.qty}{String(item.sale_mode || item.unit_type || "") === "kg" ? " kg" : ""} × {fmt(item.price || 0)}</Text>
                      {!!item.extra_qty && Number(item.extra_client_price) > 0 && (
                        <Text style={[st.modalItemMeta, { color: C.brandDark, fontWeight: "800" }]}>
                          + Ortiqcha {item.extra_qty} kg: {fmt(item.extra_client_price)}
                        </Text>
                      )}
                    </View>
                    <Pressable onPress={() => toggleItemReturn(idx)} style={[st.toggleReturnBtn, returned && st.toggleReturnBtnActive]}>
                      <Ionicons name={returned ? "close" : "checkmark"} size={16} color={returned ? "#fff" : C.success} />
                      <Text style={[st.toggleReturnTxt, returned && { color: "#fff" }]}>{returned ? "Qaytariladi" : "Oldi"}</Text>
                    </Pressable>
                  </View>
                );
              })}
            </ScrollView>

            <View style={st.modalSummary}>
              <Text style={st.modalSummaryTxt}>Yetkaziladi: {finalizeCounts.delivered} ta</Text>
              <Text style={[st.modalSummaryTxt, finalizeCounts.returned > 0 && { color: C.error }]}>Qaytadi: {finalizeCounts.returned} ta</Text>
            </View>
            {!!finalizeError && <Text style={st.finalizeError}>{finalizeError}</Text>}

            <View style={{ gap: S.sm, marginTop: S.md }}>
              <Pressable disabled={savingFinalize} style={[st.primaryModalBtn, savingFinalize && { opacity: 0.6 }]} onPress={() => submitFinalize(true)}>
                <Text style={st.primaryModalBtnTxt}>Hammasini oldi</Text>
              </Pressable>
              <Pressable disabled={savingFinalize} style={[st.secondaryModalBtn, savingFinalize && { opacity: 0.6 }]} onPress={() => submitFinalize(false)}>
                <Text style={st.secondaryModalBtnTxt}>Tanlangan holatni saqlash</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.surface },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: S.lg, paddingVertical: S.md },
  backBtn: { width: 40, height: 40, borderRadius: R.pill, backgroundColor: "rgba(255,255,255,0.12)", alignItems: "center", justifyContent: "center" },
  headerTitle: { fontSize: 17, fontWeight: "900", color: "#fff" },
  confirmBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", backgroundColor: "#FEF2F2", padding: S.md, borderBottomWidth: 1, borderBottomColor: "#FECACA" },
  confirmTxt: { color: C.onSurface, fontWeight: "700", fontSize: 13, flex: 1 },
  miniBtn: { borderRadius: R.sm, paddingHorizontal: S.md, height: 34, alignItems: "center", justifyContent: "center" },
  miniBtnTxt: { color: "#fff", fontWeight: "800", fontSize: 12 },
  statRow: { flexDirection: "row", gap: S.md },
  statCard: { flex: 1, backgroundColor: C.card, borderRadius: R.md, padding: S.md, borderWidth: 1, borderColor: C.border, alignItems: "center" },
  statVal: { fontSize: 15, fontWeight: "900", color: C.onSurface },
  statLabel: { fontSize: 10, color: C.muted, fontWeight: "600", marginTop: 4, textAlign: "center" },
  zone: { color: C.onTertiary, fontWeight: "700", fontSize: 13, marginTop: S.md },
  resetInfo: { color: C.muted, fontSize: 12, marginTop: 4, fontWeight: "600" },
  secTitle: { fontSize: 16, fontWeight: "900", color: C.onSurface, marginTop: S.xl, marginBottom: S.md },
  empty: { color: C.muted, fontSize: 13 },
  tabs: { flexDirection: "row", gap: S.sm, marginTop: S.xl, marginBottom: S.md },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", paddingVertical: S.sm, paddingHorizontal: 4, borderRadius: R.md, borderWidth: 1, borderColor: C.border, backgroundColor: C.card },
  tabActive: { backgroundColor: C.brandDark, borderColor: C.brandDark },
  tabCount: { fontSize: 18, fontWeight: "900", color: C.onSurface },
  tabLabel: { fontSize: 12, fontWeight: "700", color: C.muted, textAlign: "center" },
  okTxt: { fontSize: 13, color: C.success, fontWeight: "800", marginTop: 4 },
  courierBox: { marginTop: S.sm, padding: S.sm, borderRadius: R.sm, backgroundColor: C.tertiary },
  courierName: { fontSize: 13, fontWeight: "900", color: C.onSurface },
  courierPhone: { fontSize: 13, fontWeight: "700", color: C.brandDark, marginTop: 3 },
  card: { backgroundColor: C.card, borderRadius: R.md, padding: S.md, marginBottom: S.sm, borderWidth: 1, borderColor: C.border },
  orderNum: { fontWeight: "900", fontSize: 15, color: C.onSurface, marginBottom: 4 },
  meta: { fontSize: 13, color: C.onTertiary, marginTop: 3, flex: 1 },
  routeRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 4 },
  routeDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: C.brandDark },
  mapMini: { flexDirection: "row", alignItems: "center", gap: 3, backgroundColor: C.tertiary, borderRadius: R.pill, paddingHorizontal: 8, height: 24 },
  mapMiniTxt: { fontSize: 10, fontWeight: "800", color: C.brandDark },
  approxTxt: { fontSize: 11, color: "#B45309", fontWeight: "700", marginTop: 4 },
  itemHeader: { fontSize: 12, fontWeight: "900", color: C.onSurface, marginTop: S.sm, textTransform: "uppercase", letterSpacing: 0.3 },
  itemLine: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: C.border },
  itemName: { fontSize: 12, fontWeight: "700", color: C.onSurface },
  itemMeta: { fontSize: 11, color: C.muted, marginTop: 2 },
  returnBadge: { borderRadius: R.pill, backgroundColor: "#FEE2E2", paddingHorizontal: 8, paddingVertical: 4 },
  returnBadgeTxt: { color: C.error, fontSize: 10, fontWeight: "800" },
  returnSummary: { color: C.error, fontSize: 12, fontWeight: "800", marginTop: 4 },
  btn: { backgroundColor: C.brandDark, borderRadius: R.sm, paddingHorizontal: S.lg, height: 40, alignItems: "center", justifyContent: "center" },
  btnTxt: { color: "#fff", fontWeight: "800", fontSize: 13 },
  iconBtn: { width: 40, height: 40, borderRadius: R.sm, backgroundColor: C.tertiary, alignItems: "center", justifyContent: "center" },
  modalBackdrop: { flex: 1, backgroundColor: "rgba(15,23,42,0.45)", justifyContent: "flex-end", padding: S.lg },
  modalCard: { backgroundColor: C.card, borderRadius: R.lg, padding: S.lg, borderWidth: 1, borderColor: C.border },
  modalHeader: { flexDirection: "row", alignItems: "center", gap: S.md, marginBottom: S.md },
  modalTitle: { fontSize: 17, fontWeight: "900", color: C.onSurface },
  modalSub: { color: C.muted, fontSize: 12, marginTop: 2 },
  closeBtn: { width: 34, height: 34, borderRadius: 17, backgroundColor: C.tertiary, alignItems: "center", justifyContent: "center" },
  modalItemRow: { flexDirection: "row", alignItems: "center", gap: S.sm, paddingVertical: S.sm, borderBottomWidth: 1, borderBottomColor: C.border },
  modalItemName: { fontSize: 13, fontWeight: "800", color: C.onSurface },
  modalItemMeta: { fontSize: 12, color: C.muted, marginTop: 2 },
  toggleReturnBtn: { minWidth: 108, height: 38, borderRadius: R.pill, borderWidth: 1, borderColor: "#BBF7D0", backgroundColor: "#F0FDF4", alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 5, paddingHorizontal: 10 },
  toggleReturnBtnActive: { backgroundColor: C.error, borderColor: C.error },
  toggleReturnTxt: { fontSize: 11, fontWeight: "800", color: C.success },
  modalSummary: { flexDirection: "row", justifyContent: "space-between", marginTop: S.md, paddingTop: S.sm },
  modalSummaryTxt: { fontSize: 12, fontWeight: "800", color: C.onSurface },
  finalizeError: { color: C.error, fontSize: 12, fontWeight: "700", marginTop: 8 },
  primaryModalBtn: { height: 44, borderRadius: R.md, backgroundColor: C.success, alignItems: "center", justifyContent: "center" },
  primaryModalBtnTxt: { color: "#fff", fontWeight: "900", fontSize: 13 },
  secondaryModalBtn: { height: 44, borderRadius: R.md, backgroundColor: C.inverse, alignItems: "center", justifyContent: "center" },
  secondaryModalBtnTxt: { color: "#fff", fontWeight: "900", fontSize: 13 },
  receiptCard: { marginTop: S.md, backgroundColor: "#fff", borderWidth: 1, borderColor: C.onSurface, borderRadius: R.sm, padding: S.md },
  receiptBrandRow: { flexDirection: "row", alignItems: "center", gap: S.sm, marginBottom: 4 },
  receiptLogo: { width: 46, height: 46, borderRadius: 12 },
  receiptTitle: { fontSize: 14, fontWeight: "900", color: C.onSurface, textAlign: "left" },
  receiptMeta: { fontSize: 11, color: C.muted, textAlign: "center", marginTop: 4, marginBottom: S.sm },
  receiptMetaGrid: { flexDirection: "row", gap: S.md, marginBottom: S.sm },
  receiptMetaLine: { fontSize: 11, color: C.onSurface, marginTop: 2 },
  receiptMetaLabel: { fontWeight: "900" },
  receiptTable: { borderWidth: 1, borderColor: C.onSurface },
  receiptRow: { flexDirection: "row", borderBottomWidth: 1, borderBottomColor: C.onSurface },
  receiptHeadRow: { backgroundColor: "#F3F4F6" },
  receiptCell: { paddingVertical: 6, paddingHorizontal: 4, fontSize: 10, color: C.onSurface, borderRightWidth: 1, borderRightColor: C.onSurface },
  receiptIdx: { width: 34, textAlign: "center" },
  receiptName: { flex: 1 },
  receiptQty: { width: 54, textAlign: "center" },
  receiptPrice: { width: 92, textAlign: "right" },
  receiptSum: { width: 98, textAlign: "right", borderRightWidth: 0 },
  receiptSummaryBox: { marginTop: S.sm, alignSelf: "flex-end", width: 260 },
  receiptSummaryRow: { flexDirection: "row", justifyContent: "space-between", paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.border },
  receiptSummaryLabel: { fontSize: 11, color: C.onSurface },
  receiptSummaryValue: { fontSize: 11, color: C.onSurface, fontWeight: "800" },
  receiptSummaryRowTotal: { borderBottomWidth: 0, paddingTop: 8 },
  receiptSummaryTotalLabel: { fontSize: 14, fontWeight: "900", color: C.onSurface },
  receiptSummaryTotalValue: { fontSize: 14, fontWeight: "900", color: C.brandDark },
  receiptFooterRow: { flexDirection: "row", justifyContent: "space-between", gap: S.lg, marginTop: S.lg },
  receiptFooterLine: { flex: 1, borderTopWidth: 1, borderTopColor: C.onSurface, paddingTop: 6, fontSize: 11, color: C.onSurface, textAlign: "center" },
  printBtn: { marginTop: S.md, height: 40, borderRadius: R.sm, backgroundColor: C.inverse, alignItems: "center", justifyContent: "center", flexDirection: "row", gap: 8 },
  printBtnTxt: { color: "#fff", fontWeight: "900", fontSize: 12 },
});