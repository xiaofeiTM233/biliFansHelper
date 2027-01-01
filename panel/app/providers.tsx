"use client";

import { App, ConfigProvider, theme } from "antd";
import zhCN from "antd/locale/zh_CN";
import { createContext, useCallback, useContext, useEffect, useState } from "react";

export type ThemeMode = "dark" | "light";

type ThemeContextValue = {
  mode: ThemeMode;
  toggleTheme: () => void;
};

const ThemeContext = createContext<ThemeContextValue>({
  mode: "dark",
  toggleTheme: () => {},
});

export function useThemeMode() {
  return useContext(ThemeContext);
}

const STORAGE_KEY = "bilifans_theme";

export default function Providers({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>("dark");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved === "light" || saved === "dark") {
        setMode(saved);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = mode;
    document.body.style.colorScheme = mode;
    document.body.style.background = mode === "dark" ? "#0a0a0a" : "#f5f5f5";
  }, [mode]);

  const toggleTheme = useCallback(() => {
    setMode((prev) => {
      const next: ThemeMode = prev === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const isDark = mode === "dark";

  return (
    <ThemeContext.Provider value={{ mode, toggleTheme }}>
      <ConfigProvider
        locale={zhCN}
        theme={{
          algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
          components: {
            Layout: isDark
              ? {
                  siderBg: "#141414",
                  headerBg: "#141414",
                  bodyBg: "#0a0a0a",
                  triggerBg: "#1f1f1f",
                }
              : {
                  siderBg: "#ffffff",
                  headerBg: "#ffffff",
                  bodyBg: "#f5f5f5",
                  triggerBg: "#f0f0f0",
                },
            Menu: isDark
              ? {
                  darkItemBg: "transparent",
                  darkPopupBg: "#141414",
                }
              : {
                  itemBg: "transparent",
                },
          },
        }}
      >
        <App>{children}</App>
      </ConfigProvider>
    </ThemeContext.Provider>
  );
}
