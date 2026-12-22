import type { Metadata } from "next";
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
        <Providers>
          <AppShell>{children}</AppShell>
        </Providers>
      </body>
    </html>
  );
}
