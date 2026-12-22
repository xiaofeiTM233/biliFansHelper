"use client";

import { App, ConfigProvider, theme } from "antd";
import zhCN from "antd/locale/zh_CN";

// 固定深色主题：Layout 色板与 recorder 面板保持一致的侧边栏控制台风格
export default function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: theme.darkAlgorithm,
        components: {
          Layout: {
            siderBg: "#141414",
            headerBg: "#141414",
            bodyBg: "#0a0a0a",
            triggerBg: "#1f1f1f",
          },
          Menu: {
            darkItemBg: "transparent",
            darkPopupBg: "#141414",
          },
        },
      }}
    >
      <App>{children}</App>
    </ConfigProvider>
  );
}
