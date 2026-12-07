import * as Clipboard from "expo-clipboard";
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { mediaUrl, token } from "../google";
import { C } from "../theme";
import type { MobileProject } from "../types";
import { StepDots } from "./Projects";

const mb = (n: number) => `${Math.max(1, Math.round(n / 1e6))}MB`;

/** 완성 영상은 휴대폰 임시 폴더에 받아 두고(같은 렌더면 다시 안 받음) 재생 */
function useLocalVideo(p: MobileProject) {
  const [uri, setUri] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!p.video) return;
    const dir = new Directory(Paths.cache, "videos");
    const file = new File(dir, `${p.video.id}-${p.finalAt}.mp4`);
    if (file.exists) {
      setUri(file.uri);
      return;
    }
    let alive = true;
    setState("loading");
    (async () => {
      try {
        if (!dir.exists) dir.create();
        for (const old of dir.list()) if (old.name.startsWith(p.video!.id)) old.delete(); // 예전 렌더본 정리
        const out = await File.downloadFileAsync(mediaUrl(p.video!.id), file, { headers: { Authorization: `Bearer ${await token()}` } });
        if (alive) {
          setUri(out.uri);
          setState("idle");
        }
      } catch (e) {
        if (alive) {
          setErr((e as Error).message);
          setState("error");
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [p.video?.id, p.finalAt]);
  return { uri, state, err };
}

function Player({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return <VideoView player={player} style={s.video} nativeControls contentFit="contain" fullscreenOptions={{ enable: true }} />;
}

export function Detail({ p, onBack, onSend }: { p: MobileProject; onBack: () => void; onSend: () => void }) {
  const { uri, state, err } = useLocalVideo(p);
  const [copied, setCopied] = useState(false);
  const share = async () => {
    if (uri && (await Sharing.isAvailableAsync())) await Sharing.shareAsync(uri, { mimeType: "video/mp4", UTI: "public.mpeg-4", dialogTitle: p.name });
  };
  const copyUpload = async () => {
    if (!p.upload) return;
    await Clipboard.setStringAsync(p.upload.replace(/^#.*\n+/, ""));
    setCopied(true);
  };

  return (
    <View style={{ flex: 1 }}>
      <Pressable onPress={onBack} style={s.back}>
        <Text style={s.backText}>‹ 프로젝트</Text>
      </Pressable>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 40 }}>
        <Text style={s.h1}>{p.name}</Text>
        {p.title?.main ? <Text style={s.sub}>{[p.title.main, p.title.sub].filter(Boolean).join(" · ")}</Text> : null}
        <StepDots p={p} />
        <View style={s.chips}>
          {p.steps.map((st) => (
            <Text key={st.key} style={[s.chip, st.status === "done" && s.chipDone]}>
              {st.status === "done" ? "✓ " : st.status === "skipped" ? "– " : ""}
              {st.label}
            </Text>
          ))}
        </View>

        <Pressable style={s.btn2} onPress={onSend}>
          <Text style={s.btn2Text}>📹 이 프로젝트에 촬영본 보내기</Text>
        </Pressable>

        {p.video ? (
          <View style={s.card}>
            <Text style={s.h2}>완성 영상</Text>
            {uri ? <Player uri={uri} /> : null}
            {state === "loading" ? (
              <View style={s.loading}>
                <ActivityIndicator color={C.accent} />
                <Text style={s.dim}> 영상 받는 중… ({mb(p.video.size)})</Text>
              </View>
            ) : null}
            {state === "error" ? <Text style={s.err}>⚠️ {err}</Text> : null}
            {uri ? (
              <Pressable style={s.btn} onPress={() => void share()}>
                <Text style={s.btnText}>공유 · 사진에 저장</Text>
              </Pressable>
            ) : null}
          </View>
        ) : (
          <Text style={s.dim}>아직 완성 영상이 없어요. Mac에서 렌더하면 여기에 나와요.</Text>
        )}

        {p.upload ? (
          <View style={s.card}>
            <Text style={s.h2}>업로드 패키지</Text>
            <Text selectable style={s.body}>
              {p.upload.replace(/^#.*\n+/, "")}
            </Text>
            <Pressable style={s.btn2} onPress={() => void copyUpload()}>
              <Text style={s.btn2Text}>{copied ? "복사했어요 ✓" : "전체 복사"}</Text>
            </Pressable>
          </View>
        ) : null}

        {p.script ? (
          <View style={s.card}>
            <Text style={s.h2}>스크립트 · {p.script.label}</Text>
            {p.script.lines.map((l, i) => (
              <View key={i} style={s.line}>
                <Text style={s.section}>{l.section}</Text>
                <Text selectable style={s.body}>
                  {l.text}
                </Text>
              </View>
            ))}
          </View>
        ) : null}

        {p.storyboard ? (
          <View style={s.card}>
            <Text style={s.h2}>스토리보드 · {Math.round(p.storyboard.totalSeconds)}초</Text>
            {p.storyboard.cuts.map((c) => (
              <View key={c.no} style={s.line}>
                <Text style={s.section}>
                  컷 {c.no} · {c.start.toFixed(1)}–{c.end.toFixed(1)}초
                </Text>
                {c.subtitle ? <Text style={s.body}>“{c.subtitle}”</Text> : null}
                <Text style={s.dim}>{c.visual}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  back: { paddingHorizontal: 16, paddingVertical: 8 },
  backText: { color: C.accent, fontSize: 17 },
  h1: { color: C.text, fontSize: 24, fontWeight: "800" },
  h2: { color: C.text, fontSize: 16, fontWeight: "800" },
  sub: { color: C.dim, fontSize: 15 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip: { color: C.dim, backgroundColor: C.card, fontSize: 12, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 10, overflow: "hidden" },
  chipDone: { color: C.accent },
  card: { backgroundColor: C.card, borderRadius: 16, padding: 16, gap: 10, borderWidth: 1, borderColor: C.line },
  video: { width: "100%", aspectRatio: 9 / 16, borderRadius: 12, backgroundColor: "#000" },
  loading: { flexDirection: "row", alignItems: "center", justifyContent: "center", paddingVertical: 30 },
  btn: { backgroundColor: C.accent, borderRadius: 12, paddingVertical: 13, alignItems: "center" },
  btnText: { color: C.accentInk, fontSize: 15, fontWeight: "800" },
  btn2: { borderColor: C.accent, borderWidth: 1, borderRadius: 12, paddingVertical: 11, alignItems: "center" },
  btn2Text: { color: C.accent, fontSize: 14, fontWeight: "700" },
  line: { gap: 3, paddingTop: 6, borderTopWidth: 1, borderTopColor: C.line },
  section: { color: C.accent, fontSize: 12, fontWeight: "700" },
  body: { color: C.text, fontSize: 14, lineHeight: 21 },
  dim: { color: C.dim, fontSize: 13, lineHeight: 19 },
  err: { color: C.warn },
});
