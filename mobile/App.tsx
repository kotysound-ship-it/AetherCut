// AetherCut 모바일 — Mac 앱의 짝꿍(8단계 1차): 구글 로그인 → 프로젝트 진행 상황 · 스크립트 · 완성 영상 보기/공유
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import { ActivityIndicator, BackHandler, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { loadAuth, signOut, type Auth } from "./src/google";
import { Detail } from "./src/screens/Detail";
import { Login } from "./src/screens/Login";
import { Projects } from "./src/screens/Projects";
import { C } from "./src/theme";
import type { MobileProject } from "./src/types";

export default function App() {
  const [auth, setAuth] = useState<Auth | null | undefined>(undefined);
  const [open, setOpen] = useState<MobileProject | null>(null);
  useEffect(() => void loadAuth().then(setAuth), []);
  useEffect(() => {
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!open) return false;
      setOpen(null);
      return true;
    });
    return () => sub.remove();
  }, [open]);

  return (
    <SafeAreaProvider>
      <SafeAreaView style={{ flex: 1, backgroundColor: C.bg }}>
        <StatusBar style="light" />
        {auth === undefined ? (
          <View style={{ flex: 1, justifyContent: "center" }}>
            <ActivityIndicator color={C.accent} />
          </View>
        ) : !auth ? (
          <Login onDone={setAuth} />
        ) : open ? (
          <Detail p={open} onBack={() => setOpen(null)} />
        ) : (
          <Projects email={auth.email} onOpen={setOpen} onSignOut={() => void signOut().then(() => setAuth(null))} />
        )}
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
