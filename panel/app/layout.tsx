import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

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
        <nav className="nav">
          <Link href="/">任务面板</Link>
          <Link href="/settings">设置</Link>
          <Link href="/logs">日志</Link>
        </nav>
        <main className="main">{children}</main>
      </body>
    </html>
  );
}
