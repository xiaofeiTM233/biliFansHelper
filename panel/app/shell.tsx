"use client";

import { ConfigProvider, Layout, Menu, Tag, Typography, theme } from "antd";
import type { MenuProps } from "antd";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode, type SVGProps } from "react";

// antd 会向图标注入 item-icon 类名，必须透传到 svg，菜单项才会按规则留出图标与文字的间距
function MenuIcon({ children, ...props }: SVGProps<SVGSVGElement> & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {children}
    </svg>
  );
}

const MENU_ITEMS: MenuProps["items"] = [
  {
    key: "/",
    icon: (
      <MenuIcon>
        <rect x="3" y="3" width="7.5" height="7.5" rx="1.5" />
        <rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5" />
        <rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5" />
        <rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5" />
      </MenuIcon>
    ),
    label: "仪表盘",
  },
  {
    key: "/tasks",
    icon: (
      <MenuIcon>
        <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" />
        <rect x="9" y="3" width="6" height="4" rx="1" />
        <path d="M9 12h6" />
        <path d="M9 16h6" />
      </MenuIcon>
    ),
    label: "任务面板",
  },
  {
    key: "/settings",
    icon: (
      <MenuIcon>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
      </MenuIcon>
    ),
    label: "设置",
  },
  {
    key: "/logs",
    icon: (
      <MenuIcon>
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="16" y1="13" x2="8" y2="13" />
        <line x1="16" y1="17" x2="8" y2="17" />
      </MenuIcon>
    ),
    label: "日志",
  },
];

const PAGE_TITLES: Record<string, string> = {
  "/": "仪表盘",
  "/tasks": "任务面板",
  "/settings": "设置",
  "/logs": "日志",
};

export default function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { token } = theme.useToken();
  const [collapsed, setCollapsed] = useState(false);
  // 页面会以 .html 地址直接打开，去掉后缀才能与预渲染时的路径一致，否则水合时标题文本对不上
  const current = pathname === "/" ? "/" : pathname.replace(/\.html$/, "").replace(/\/+$/, "");
  const borderColor = token.colorBorderSecondary;

  // 菜单项留出外边距并使用小圆角，选中态沿用全局主题的浅色主色底
  const siderTheme = useMemo(
    () => ({
      components: {
        Menu: {
          itemMarginInline: 8,
          itemBorderRadius: 6,
          iconMarginInlineEnd: 10,
          itemHoverColor: token.colorPrimaryHover,
        },
      },
    }),
    [token.colorPrimaryHover]
  );

  const collapseLabel = collapsed ? "展开侧栏" : "收起侧栏";

  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Layout.Sider
        collapsed={collapsed}
        trigger={null}
        collapsedWidth={64}
        width={208}
        style={{
          display: "flex",
          flexDirection: "column",
          background: token.colorBgContainer,
          borderRight: `1px solid ${borderColor}`,
        }}
      >
        <div
          style={{
            height: 64,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: collapsed ? "center" : "flex-start",
            gap: 10,
            padding: collapsed ? 0 : "0 16px",
            overflow: "hidden",
          }}
        >
          <span
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              background: token.colorPrimary,
              color: "#fff",
              display: "grid",
              placeItems: "center",
              flexShrink: 0,
            }}
          >
            <MenuIcon>
              <path d="M12 3l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.4l6-.9z" />
            </MenuIcon>
          </span>
          {!collapsed && (
            <span style={{ fontSize: 16, fontWeight: 600, color: token.colorText, whiteSpace: "nowrap" }}>
              粉丝团任务助手
            </span>
          )}
        </div>
        <ConfigProvider theme={siderTheme}>
          <Menu
            mode="inline"
            inlineIndent={16}
            items={MENU_ITEMS}
            selectedKeys={[current]}
            onClick={({ key }) => router.push(key)}
            style={{ flex: 1, borderInlineEnd: "none", background: "transparent", paddingBlock: 8 }}
          />
        </ConfigProvider>
        <div
          role="button"
          tabIndex={0}
          aria-label={collapseLabel}
          title={collapseLabel}
          onClick={() => setCollapsed((value) => !value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") setCollapsed((value) => !value);
          }}
          style={{
            height: 48,
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: collapsed ? "center" : "flex-start",
            gap: 10,
            padding: collapsed ? 0 : "0 24px",
            borderTop: `1px solid ${borderColor}`,
            color: token.colorTextSecondary,
            cursor: "pointer",
            whiteSpace: "nowrap",
          }}
        >
          <MenuIcon style={{ transform: collapsed ? "rotate(180deg)" : undefined }}>
            <path d="m11 17-5-5 5-5" />
            <path d="m18 17-5-5 5-5" />
          </MenuIcon>
          {!collapsed && <span>{collapseLabel}</span>}
        </div>
      </Layout.Sider>
      <Layout>
        <Layout.Header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 24px",
            borderBottom: `1px solid ${borderColor}`,
          }}
        >
          <span style={{ fontSize: 15, fontWeight: 600 }}>{PAGE_TITLES[current] ?? "仪表盘"}</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 12 }}>
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              ● 服务正常
            </Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              自动刷新已开启
            </Typography.Text>
          </span>
        </Layout.Header>
        <Layout.Content style={{ padding: 24 }}>{children}</Layout.Content>
      </Layout>
    </Layout>
  );
}
