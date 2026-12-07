import { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { cancelRequest, findFile, pendingRequests, readJson, type MobileRequest } from "../google";
import { C } from "../theme";
import type { MobileIndex, MobileProject } from "../types";

const when = (t: string | number) => {
  const d = new Date(t);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

export function StepDots({ p }: { p: MobileProject }) {
  return (
    <View style={s.dots}>
      {p.steps.map((st) => (
        <View key={st.key} style={[s.dot, st.status === "done" ? s.dotDone : st.status === "skipped" ? s.dotSkip : null]} />
      ))}
    </View>
  );
}
export const nextStep = (p: MobileProject) => p.steps.find((x) => x.status === "todo")?.label;

export function Projects({ email, onOpen, onNew, onSignOut }: { email: string; onOpen: (p: MobileProject) => void; onNew: () => void; onSignOut: () => void }) {
  const [idx, setIdx] = useState<MobileIndex | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [pending, setPending] = useState<MobileRequest[]>([]);
  const load = useCallback(async () => {
    setBusy(true);
    setErr("");
    try {
      const f = await findFile("mobile-index.json");
      setIdx(f ? await readJson<MobileIndex>(f.id) : { version: 1, updatedAt: "", device: "", projects: [] });
      setPending(await pendingRequests());
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, []);
  useEffect(() => void load(), [load]);

  return (
    <View style={{ flex: 1 }}>
      <View style={s.head}>
        <Text style={s.h1}>내 프로젝트</Text>
        <Pressable onPress={onSignOut}>
          <Text style={s.dim}>{email} · 로그아웃</Text>
        </Pressable>
      </View>
      <Pressable style={s.newBtn} onPress={onNew}>
        <Text style={s.newText}>＋ 새 프로젝트 · 촬영본 보내기</Text>
      </Pressable>
      {pending.length ? (
        <View style={[s.pad, { gap: 8, paddingTop: 10 }]}>
          {pending.map((r) => (
            <View key={r.id} style={s.pending}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={s.name} numberOfLines={1}>
                  {r.type === "new" ? "새 프로젝트 · " : ""}
                  {r.name}
                </Text>
                <Text style={s.dim}>
                  {r.files.length ? `촬영본 ${r.files.length}개 · ` : ""}Mac 받기 대기 중 (Mac에서 AetherCut이 켜져 있으면 1분 안에)
                </Text>
              </View>
              <Pressable onPress={() => void cancelRequest(r).then(load)} hitSlop={8}>
                <Text style={s.cancel}>취소</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {idx?.updatedAt ? <Text style={[s.dim, s.pad]}>Mac({idx.device})에서 {when(idx.updatedAt)}에 보낸 내용 · 아래로 당기면 새로고침</Text> : null}
      {err ? <Text style={[s.err, s.pad]}>⚠️ {err}</Text> : null}
      <FlatList
        data={idx?.projects ?? []}
        keyExtractor={(p) => p.folder}
        contentContainerStyle={{ padding: 16, gap: 12 }}
        refreshControl={<RefreshControl refreshing={busy} onRefresh={() => void load()} tintColor={C.accent} />}
        ListEmptyComponent={
          !busy && idx ? (
            <Text style={[s.dim, { textAlign: "center", marginTop: 40, lineHeight: 22 }]}>
              아직 받은 프로젝트가 없어요.{"\n"}Mac의 AetherCut 설정 → 구글 계정 동기화에서{"\n"}[지금 동기화]를 눌러 주세요.{"\n"}(안내가 보이면 Mac에서 한 번 다시 로그인)
            </Text>
          ) : undefined
        }
        renderItem={({ item: p }) => (
          <Pressable style={s.card} onPress={() => onOpen(p)}>
            <View style={s.row}>
              <Text style={s.name} numberOfLines={1}>
                {p.name}
              </Text>
              {p.video ? <Text style={s.badge}>▶ 완성 영상</Text> : null}
            </View>
            {p.title?.main ? <Text style={s.sub}>{p.title.main}</Text> : null}
            <StepDots p={p} />
            <Text style={s.dim}>{nextStep(p) ? `다음 단계: ${nextStep(p)}` : "모든 단계 완료"} · {when(p.updatedAt)}</Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const s = StyleSheet.create({
  head: { flexDirection: "row", justifyContent: "space-between", alignItems: "flex-end", paddingHorizontal: 16, paddingTop: 8 },
  h1: { color: C.text, fontSize: 26, fontWeight: "800" },
  pad: { paddingHorizontal: 16, paddingTop: 6 },
  card: { backgroundColor: C.card, borderRadius: 16, padding: 16, gap: 8, borderWidth: 1, borderColor: C.line },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  name: { color: C.text, fontSize: 17, fontWeight: "700", flex: 1 },
  sub: { color: C.dim, fontSize: 14 },
  badge: { color: C.accentInk, backgroundColor: C.accent, fontSize: 12, fontWeight: "800", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, overflow: "hidden" },
  dots: { flexDirection: "row", gap: 5 },
  dot: { flex: 1, height: 5, borderRadius: 3, backgroundColor: C.card2 },
  dotDone: { backgroundColor: C.accent },
  dotSkip: { backgroundColor: "rgba(46,240,160,0.3)" },
  dim: { color: C.dim, fontSize: 12 },
  err: { color: C.warn },
  newBtn: { marginHorizontal: 16, marginTop: 12, backgroundColor: C.accent, borderRadius: 12, paddingVertical: 12, alignItems: "center" },
  newText: { color: C.accentInk, fontSize: 15, fontWeight: "800" },
  pending: { flexDirection: "row", alignItems: "center", gap: 10, backgroundColor: C.card2, borderRadius: 12, padding: 12, borderWidth: 1, borderColor: C.accent },
  cancel: { color: C.dim, fontSize: 13 },
});
