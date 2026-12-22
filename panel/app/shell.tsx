"use client";

import { Layout, Typography } from "antd";
import NavMenu from "./nav";

// 布局壳必须是 client 组件：antd 组件在 server 组件中是 client reference 代理，无成员属性
export default function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Header style={{ display: "flex", alignItems: "center", gap: 24, paddingInline: 24 }}>
        <Typography.Title level={5} style={{ color: "inherit", margin: 0 }}>
          粉丝团任务助手
        </Typography.Title>
        <NavMenu />
      </Layout.Header>
      <Layout.Content style={{ padding: 24 }}>
        <div style={{ maxWidth: 1200, margin: "0 auto" }}>{children}</div>
      </Layout.Content>
    </Layout>
  );
}
