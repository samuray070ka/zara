import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  View,
  Text,
  Pressable,
  StyleSheet,
  FlatList,
  ScrollView,
  ActivityIndicator,
  useWindowDimensions,
} from "react-native";
import { useRouter, useLocalSearchParams } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { C, S, R } from "@/src/lib/theme";
import { useLang, ml } from "@/src/lib/i18n";
import { api } from "@/src/lib/api";
import { fetchCategories, readCachedCategories } from "@/src/lib/categories";
import ProductCard from "@/src/components/ProductCard";

const PAGE = 20;

/** Backend skip~180+ da 500 beradi. Narx oralig'iga bo'lib yuklaymiz. */
const PRICE_RANGES: [number, number][] = [
  [0, 2000],
  [2000, 4000],
  [4000, 6000],
  [6000, 8000],
  [8000, 10000],
  [10000, 12000],
  [12000, 15000],
  [15000, 20000],
  [20000, 30000],
  [30000, 50000],
  [50000, 100000],
  [100000, 1_000_000_000],
];

// Rasmsiz kelgan mahsulotlarning rasmini alohida olib kelish (bir vaqtda ko'pi bilan 4 ta)
const isImg = (s: any) => typeof s === "string" && s.trim().length > 10;
const hasImage = (p: any) => isImg(p?.preview_image) || isImg(p?.image) || isImg(p?.images?.[0]);
const imageCache = new Map<string, string[]>();
let running = 0;
const waiting: (() => void)[] = [];

async function loadImages(id: string, needed: () => boolean): Promise<string[]> {
  const cached = imageCache.get(id);
  if (cached) return cached;
  if (running >= 4) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    if (!needed()) return [];
    const full = await api(`/products/${id}`, { skipAuth: true });
    const images: string[] = [...(full?.images || []), full?.preview_image, full?.image].filter(isImg);
    if (images.length) imageCache.set(id, images);
    return images;
  } catch {
    return [];
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function unwrap(data: any): any[] {
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.products)) return data.products;
  if (Array.isArray(data)) return data;
  return [];
}

function matchCategory(p: any, catId?: string): boolean {
  if (!catId) return true;
  const id = String(catId);
  const candidates: any[] = [
    p?.category_id,
    p?.categoryId,
    p?.subcategory_id,
    p?.subCategoryId,
    p?.cat_id,
    p?.category?.id,
    p?.category,
  ];
  if (Array.isArray(p?.categories)) {
    for (const c of p.categories) candidates.push(c?.id ?? c);
  }
  if (Array.isArray(p?.category_ids)) {
    for (const c of p.category_ids) candidates.push(c);
  }
  return candidates.some((x) => x != null && String(x) === id);
}

async function fetchPage(opts: {
  category_id?: string;
  seller_id?: string;
  sort?: string;
  limit: number;
  skip: number;
  min_price?: number;
  max_price?: number;
}): Promise<{ items: any[]; total: number; ok: boolean }> {
  const q: string[] = [
    `limit=${opts.limit}`,
    `skip=${opts.skip}`,
    `sort=${encodeURIComponent(opts.sort || "new")}`,
  ];
  if (opts.category_id) q.push(`category_id=${encodeURIComponent(opts.category_id)}`);
  if (opts.seller_id) q.push(`seller_id=${encodeURIComponent(opts.seller_id)}`);
  if (opts.min_price != null) q.push(`min_price=${opts.min_price}`);
  if (opts.max_price != null) q.push(`max_price=${opts.max_price}`);

  for (const skipAuth of [true, false]) {
    try {
      const data = await api(`/products?${q.join("&")}`, { skipAuth });
      return {
        items: unwrap(data),
        total: Number(data?.total) || 0,
        ok: true,
      };
    } catch {
      /* next */
    }
  }
  return { items: [], total: 0, ok: false };
}

export default function CategoryPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const { t, lang } = useLang();
  const [items, setItems] = useState<any[]>([]);
  const [cats, setCats] = useState<any[]>([]);
  const [sub, setSub] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [title, setTitle] = useState("");
  const [total, setTotal] = useState(0);
  const [hint, setHint] = useState("");

  const seenRef = useRef(new Set<string>());
  const itemsRef = useRef<any[]>([]);
  const totalRef = useRef(0);
  const reqIdRef = useRef(0);

  const isSeller = id?.startsWith("seller-");
  const sellerId = isSeller ? id!.replace("seller-", "") : null;
  const isAll = id === "all";
  const categoryId = !isSeller && !isAll ? String(sub || id) : undefined;

  const cols = Math.min(6, Math.max(2, Math.floor(width / 220)));
  const cardW = (Math.min(width, 1200) - S.lg * 2 - S.md * (cols - 1)) / cols;

  useEffect(() => {
    let active = true;
    const applyCategories = (c: any[]) => {
      if (!active) return;
      setCats(c);
      if (isAll) setTitle("Hammasi");
      else if (!isSeller) {
        const cat = c.find((x: any) => x.id === id);
        if (cat) setTitle(ml(cat.name, lang));
      }
    };
    readCachedCategories()
      .then((cached) => {
        if (cached?.length) applyCategories(cached);
      })
      .catch(() => {});
    fetchCategories().then(applyCategories).catch(() => {});
    return () => {
      active = false;
    };
  }, [id, lang, isSeller, isAll]);

  const fillImages = (list: any[]) => {
    const rid = reqIdRef.current;
    list
      .filter((p) => !hasImage(p))
      .forEach(async (p) => {
        const pid = String(p.id);
        const needed = () =>
          reqIdRef.current === rid && itemsRef.current.some((x) => String(x.id) === pid);
        const images = await loadImages(pid, needed);
        if (!images.length || !needed()) return;
        itemsRef.current = itemsRef.current.map((x) =>
          String(x.id) === pid ? { ...x, images, image: images[0], preview_image: images[0] } : x
        );
        setItems(itemsRef.current);
      });
  };

  const publish = (batch: any[]) => {
    if (!batch.length) return 0;
    const add: any[] = [];
    for (const p of batch) {
      const pid = String(p?.id || "");
      if (!pid || seenRef.current.has(pid)) continue;
      seenRef.current.add(pid);
      add.push(p);
    }
    if (add.length) {
      itemsRef.current = [...itemsRef.current, ...add];
      setItems([...itemsRef.current]);
      fillImages(add);
    }
    return add.length;
  };

  const reached = () =>
    totalRef.current > 0 && itemsRef.current.length >= totalRef.current;

  const loadRange = async (
    fresh: () => boolean,
    extra: {
      category_id?: string;
      seller_id?: string;
      min_price?: number;
      max_price?: number;
      sort?: string;
    },
    maxSkip = 120
  ) => {
    let skip = 0;
    let fails = 0;
    while (fresh() && skip <= maxSkip && fails < 3 && !reached()) {
      const r = await fetchPage({
        ...extra,
        limit: PAGE,
        skip,
        sort: extra.sort || "new",
      });
      if (!fresh()) return;
      if (r.total > 0 && !extra.min_price && !extra.max_price && !extra.seller_id) {
        // faqat asosiy so'rovdan total olamiz
        totalRef.current = Math.max(totalRef.current, r.total);
        setTotal(totalRef.current);
      }
      if (!r.ok) {
        fails++;
        skip += PAGE;
        continue;
      }
      fails = 0;
      publish(r.items);
      if (r.items.length === 0) break;
      skip += PAGE;
      if (r.items.length < PAGE) break;
    }
  };

  const loadAll = useCallback(async () => {
    const rid = ++reqIdRef.current;
    const fresh = () => reqIdRef.current === rid;

    seenRef.current = new Set();
    itemsRef.current = [];
    totalRef.current = 0;
    setItems([]);
    setTotal(0);
    setLoading(true);
    setLoadingMore(false);
    setHint("");

    try {
      // 1) Oddiy yuklash (skip past — ishlaydi)
      setHint("Yuklanmoqda...");
      await loadRange(
        fresh,
        {
          category_id: categoryId,
          seller_id: isSeller ? String(sellerId) : undefined,
          sort: "new",
        },
        150
      );

      if (fresh()) {
        setLoading(false);
        if (!reached()) setLoadingMore(true);
      }

      // 2) Total hali noma'lum bo'lsa — 1-sahifadan olish
      if (fresh() && totalRef.current === 0 && categoryId) {
        const r = await fetchPage({
          category_id: categoryId,
          limit: 1,
          skip: 0,
          sort: "new",
        });
        if (r.total > 0) {
          totalRef.current = r.total;
          setTotal(r.total);
        }
      }

      // 3) NARX ORALIG'I — asosiy yechim (skip past qoladi)
      if (fresh() && !reached() && categoryId) {
        setHint("Narx bo'yicha to'ldirilmoqda...");
        for (const [minP, maxP] of PRICE_RANGES) {
          if (!fresh() || reached()) break;
          await loadRange(
            fresh,
            {
              category_id: categoryId,
              min_price: minP,
              max_price: maxP,
              sort: "new",
            },
            80
          );
        }
      }

      // 4) Sotuvchilar bo'yicha
      if (fresh() && !reached() && categoryId) {
        setHint("Sotuvchilar bo'yicha...");
        const sellers = [
          ...new Set(
            itemsRef.current
              .map((p) => p?.seller_id)
              .filter(Boolean)
              .map(String)
          ),
        ];
        for (const sid of sellers) {
          if (!fresh() || reached()) break;
          await loadRange(
            fresh,
            { seller_id: sid, sort: "new" },
            200
          );
          // seller mahsulotlaridan faqat shu kategoriya
          // publish allaqachon hammasi qo'shadi — filter kerak
        }
        // seller yuklashda category filter yo'q edi — ortiqcha mahsulot qo'shilgan bo'lishi mumkin
        // qayta filter
        if (categoryId) {
          const filtered = itemsRef.current.filter((p) => matchCategory(p, categoryId));
          if (filtered.length !== itemsRef.current.length) {
            seenRef.current = new Set(filtered.map((p) => String(p.id)));
            itemsRef.current = filtered;
            setItems([...filtered]);
          }
        }
        // seller + category birga
        for (const sid of sellers) {
          if (!fresh() || reached()) break;
          await loadRange(
            fresh,
            { seller_id: sid, category_id: categoryId, sort: "new" },
            100
          );
        }
      }

      // 5) Boshqa sort + past skip
      if (fresh() && !reached() && categoryId) {
        setHint("Qo'shimcha sort...");
        for (const sort of ["mix", "cheap", "expensive", "popular"]) {
          if (!fresh() || reached()) break;
          await loadRange(fresh, { category_id: categoryId, sort }, 100);
        }
      }

      // 6) Global + client filter (subcategory ham)
      if (fresh() && !reached() && categoryId) {
        setHint("Yakuniy tekshiruv...");
        for (const sort of ["new", "mix"]) {
          if (!fresh() || reached()) break;
          let skip = 0;
          let fails = 0;
          while (fresh() && skip < 400 && fails < 4 && !reached()) {
            const r = await fetchPage({ limit: 25, skip, sort });
            if (!r.ok) {
              fails++;
              skip += 25;
              continue;
            }
            fails = 0;
            publish(r.items.filter((p) => matchCategory(p, categoryId)));
            if (!r.items.length) break;
            skip += 25;
            if (r.items.length < 25) break;
          }
        }
      }
    } finally {
      if (fresh()) {
        setLoading(false);
        setLoadingMore(false);
        setHint("");
      }
    }
  }, [categoryId, isSeller, sellerId]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const subCats = cats.filter((c) => c.parent_id === id);

  return (
    <View style={[st.root, { paddingTop: insets.top }]}>
      <View style={st.header}>
        <Pressable testID="category-back-button" onPress={() => router.back()} style={st.backBtn}>
          <Ionicons name="arrow-back" size={22} color={C.onSurface} />
        </Pressable>
        <Text style={st.headerTitle} numberOfLines={1}>
          {title || t("catalog")}
        </Text>
        <Pressable testID="category-search-button" onPress={() => router.push("/search")} style={st.backBtn}>
          <Ionicons name="search" size={20} color={C.onSurface} />
        </Pressable>
      </View>

      {subCats.length > 0 && (
        <View style={{ height: 56, justifyContent: "center" }}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: S.lg, gap: S.sm, alignItems: "center" }}
          >
            <Pressable
              testID="category-sub-all"
              style={[st.chip, !sub && st.chipActive]}
              onPress={() => setSub(null)}
            >
              <Text style={[st.chipTxt, !sub && { color: "#fff" }]}>{t("all")}</Text>
            </Pressable>
            {subCats.map((c) => (
              <Pressable
                key={c.id}
                testID={`category-sub-${c.id}`}
                style={[st.chip, sub === c.id && st.chipActive]}
                onPress={() => setSub(c.id)}
              >
                <Text style={[st.chipTxt, sub === c.id && { color: "#fff" }]}>
                  {ml(c.name, lang)}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      )}

      <View
        style={{
          paddingHorizontal: S.lg,
          paddingVertical: S.sm,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <View style={[st.chip, st.chipActive]}>
          <Text style={[st.chipTxt, { color: "#fff" }]}>Hammasi</Text>
        </View>
        {total > 0 && (
          <Text style={{ color: C.muted, fontSize: 12, fontWeight: "600" }}>
            {items.length}/{total}
          </Text>
        )}
        {!!hint && (
          <Text style={{ color: C.brandDark, fontSize: 12, fontWeight: "700" }}>{hint}</Text>
        )}
      </View>

      {loading && items.length === 0 ? (
        <View style={st.centerLoad}>
          <ActivityIndicator size="large" color={C.brand} />
          <Text style={st.loadTxt}>Mahsulotlar yuklanmoqda...</Text>
        </View>
      ) : (
        <FlatList
          key={cols}
          testID="category-products-list"
          data={items}
          keyExtractor={(p, i) => p?.id || `p-${i}`}
          numColumns={cols}
          columnWrapperStyle={{
            paddingHorizontal: S.lg,
            maxWidth: 1200,
            alignSelf: "center",
            width: "100%",
          }}
          contentContainerStyle={{ paddingTop: S.md, paddingBottom: S.xl }}
          renderItem={({ item, index }) => (
            <View
              style={{
                width: cardW,
                marginBottom: S.md,
                marginRight: (index + 1) % cols === 0 ? 0 : S.md,
              }}
            >
              <ProductCard product={item} index={index % cols} />
            </View>
          )}
          ListFooterComponent={
            loading || loadingMore ? (
              <View style={st.footerLoad}>
                <ActivityIndicator color={C.brand} />
                <Text style={st.loadTxt}>
                  Yuklanmoqda... ({items.length}
                  {total ? ` / ${total}` : ""})
                </Text>
              </View>
            ) : (
              <View style={{ paddingVertical: 16, alignItems: "center", gap: 8 }}>
                <Text style={[st.loadTxt, { textAlign: "center" }]}>
                  Jami {items.length}
                  {total ? ` / ${total}` : ""} ta mahsulot
                </Text>
                {total > 0 && items.length < total && (
                  <Pressable onPress={loadAll} style={st.retryBtn}>
                    <Text style={st.retryTxt}>Qayta yuklash</Text>
                  </Pressable>
                )}
              </View>
            )
          }
          ListEmptyComponent={
            !loading ? (
              <Text style={{ textAlign: "center", color: C.muted, marginTop: 60 }}>
                Mahsulotlar yo'q
              </Text>
            ) : null
          }
        />
      )}
    </View>
  );
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.surface },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: S.sm,
    paddingHorizontal: S.lg,
    paddingVertical: S.sm,
    backgroundColor: C.card,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: R.pill,
    backgroundColor: C.tertiary,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: "900",
    color: C.onSurface,
    flex: 1,
    textAlign: "center",
  },
  chip: {
    height: 36,
    paddingHorizontal: S.md,
    borderRadius: R.pill,
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.border,
    justifyContent: "center",
    flexShrink: 0,
  },
  chipActive: { backgroundColor: C.inverse, borderColor: C.inverse },
  chipTxt: { fontSize: 13, fontWeight: "600", color: C.onTertiary },
  centerLoad: { marginTop: 60, alignItems: "center", gap: 12 },
  footerLoad: { paddingVertical: 20, alignItems: "center", gap: 8 },
  loadTxt: { fontSize: 13, color: C.muted, fontWeight: "600" },
  retryBtn: {
    backgroundColor: C.brandDark,
    borderRadius: R.sm,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  retryTxt: { color: "#fff", fontWeight: "800", fontSize: 13 },
});