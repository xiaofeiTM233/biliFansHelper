"use client";

import { Menu } from "antd";
import type { MenuProps } from "antd";
import Link from "next/link";
import { usePathname } from "next/navigation";

const items: MenuProps["items"] = [
  { key: "/", label: <Link href="/">任务面板</Link> },
  { key: "/settings", label: <Link href="/settings">设置</Link> },
  { key: "/logs", label: <Link href="/logs">日志</Link> },
];

export default function NavMenu() {
  const pathname = usePathname();
  const selected = pathname === "/settings" || pathname === "/logs" ? pathname : "/";
  return (
    <Menu
      mode="horizontal"
      selectedKeys={[selected]}
      items={items}
      style={{ flex: 1, minWidth: 0, borderBottom: "none" }}
    />
  );
}
