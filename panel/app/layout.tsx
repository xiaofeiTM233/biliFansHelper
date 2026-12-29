// panel/app/layout.tsx
import type { Metadata } from "next";
// antd 样式由 CSS-in-JS 在运行时生成，注册表把构建期收集到的样式内联进静态 HTML，否则首屏会先渲染出无样式页面
import { AntdRegistry } from "@ant-design/nextjs-registry";
import "./globals.css";
import AppShell from "./shell";
import Providers from "./providers";

export const metadata: Metadata = {
  title: "粉丝团任务助手",
  description: "B站粉丝团任务自动化面板",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>
        <AntdRegistry>
          <Providers>
            <AppShell>{children}</AppShell>
          </Providers>
        </AntdRegistry>
      </body>
    </html>
  );
}
