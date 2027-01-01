// panel/app/shell.tsx
"use client";

import { DisconnectOutlined, KeyOutlined, LinkOutlined, LockOutlined, LogoutOutlined, MenuOutlined } from "@ant-design/icons";
import { App as AntApp, Button, Card, Checkbox, ConfigProvider, Drawer, Form, Grid, Input, Layout, Menu, Space, Spin, Tag, Typography, theme } from "antd";
import type { MenuProps } from "antd";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode, type SVGProps } from "react";
import { connect, DEFAULT_API_BASE, logout, resetAll, useConnection, verify } from "@/lib/connection";
import { useThemeMode } from "./providers";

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

// 菜单项留出外边距并使用小圆角，选中态沿用 antd 深色菜单的默认主色实心底与白色文字
const SIDER_MENU_THEME = {
  components: {
    Menu: {
      itemMarginInline: 8,
      itemBorderRadius: 6,
      iconMarginInlineEnd: 10,
    },
  },
};

// 未连接时替代主界面，布局与交互沿用 recorder 面板的连接表单
interface ConnectFormValues {
  apiBase: string;
  token: string;
  remember: boolean;
  autoConnect: boolean;
}

function ConnectForm() {
  const { connection, error } = useConnection();
  const { message } = AntApp.useApp();
  const [submitting, setSubmitting] = useState(false);
  const [form] = Form.useForm<ConnectFormValues>();

  // 公共面板上 window.location.origin 是面板自身而非服务端，故默认地址不取自当前页面
  const defaultBase = connection.apiBase || DEFAULT_API_BASE;

  const onFinish = async (values: ConnectFormValues) => {
    setSubmitting(true);
    try {
      const failure = await connect({ ...values, token: values.token ?? "" });
      if (failure) message.error(failure);
      else message.success("连接成功");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
      }}
    >
      <Card
        style={{
          width: "100%",
          maxWidth: 440,
          boxShadow: "0 10px 40px rgba(0,0,0,0.35)",
          borderRadius: 12,
        }}
        styles={{ body: { padding: 32 } }}
      >
        <Space orientation="vertical" size={4} style={{ width: "100%", marginBottom: 24 }}>
          <Typography.Title level={3} style={{ margin: 0 }}>
            粉丝团任务助手
          </Typography.Title>
          <Typography.Text type="secondary">连接到服务端后管理粉丝团任务</Typography.Text>
        </Space>

        <Form<ConnectFormValues>
          form={form}
          layout="vertical"
          autoComplete="off"
          initialValues={{
            apiBase: defaultBase,
            token: connection.token,
            remember: connection.remember,
            autoConnect: connection.autoConnect,
          }}
          onFinish={onFinish}
          requiredMark={false}
        >
          <Form.Item
            name="apiBase"
            label="连接地址"
            rules={[
              { required: true, message: "请输入连接地址" },
              {
                validator: (_, value: string) => {
                  if (!value) return Promise.resolve();
                  try {
                    new URL(value);
                    return Promise.resolve();
                  } catch {
                    return Promise.reject(new Error("请输入有效的 URL，例如 http://127.0.0.1:5700"));
                  }
                },
              },
            ]}
          >
            <Input size="large" prefix={<LinkOutlined />} placeholder={DEFAULT_API_BASE} autoComplete="off" />
          </Form.Item>

          <Form.Item
            name="token"
            label="访问令牌"
            extra="服务端在设置页设置了访问令牌时必填，否则留空"
            rules={[{ required: false }]}
          >
            <Input.Password
              size="large"
              prefix={<KeyOutlined />}
              placeholder="留空表示不使用"
              autoComplete="new-password"
              visibilityToggle={false}
            />
          </Form.Item>

          <Form.Item name="remember" valuePropName="checked" noStyle>
            <Checkbox>记住令牌</Checkbox>
          </Form.Item>
          <Form.Item name="autoConnect" valuePropName="checked" noStyle>
            <Checkbox style={{ marginLeft: 16 }}>自动连接</Checkbox>
          </Form.Item>

          <Form.Item style={{ marginBottom: 0, marginTop: 24 }}>
            <Button
              type="primary"
              htmlType="submit"
              block
              size="large"
              loading={submitting}
              icon={<LockOutlined />}
            >
              连接
            </Button>
          </Form.Item>
        </Form>

        {error ? (
          <Typography.Paragraph type="danger" style={{ marginTop: 16, marginBottom: 0, fontSize: 12 }}>
            {error}
          </Typography.Paragraph>
        ) : null}

        <div style={{ marginTop: 16, textAlign: "right", fontSize: 12 }}>
          <Button
            type="link"
            size="small"
            style={{ padding: 0 }}
            icon={<DisconnectOutlined />}
            onClick={() => {
              resetAll();
              form.setFieldsValue({ apiBase: DEFAULT_API_BASE, token: "", remember: false, autoConnect: false });
            }}
          >
            清除已保存配置
          </Button>
        </div>
      </Card>
    </div>
  );
}

export default function AppShell({ children }: { children: ReactNode }) {
  const { status } = useConnection();
  // 首次挂载用已保存的凭据验证一次；服务端未启用鉴权时直接进入，无需用户操作
  useEffect(() => {
    void verify();
  }, []);

  if (status === "checking") {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center" }}>
        <Spin size="large" />
      </div>
    );
  }
  if (status === "disconnected") return <ConnectForm />;
  return <MainLayout>{children}</MainLayout>;
}

function MainLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { token } = theme.useToken();
  const { connection } = useConnection();
  const [collapsed, setCollapsed] = useState(false);
  const { mode, toggleTheme } = useThemeMode();
  const screens = Grid.useBreakpoint();
  const isMobile = screens.md === false;
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  // 页面会以 .html 地址直接打开，去掉后缀才能与预渲染时的路径一致，否则水合时标题文本对不上
  const current = pathname === "/" ? "/" : pathname.replace(/\.html$/, "").replace(/\/+$/, "");
  const borderColor = token.colorBorderSecondary;

  const collapseLabel = collapsed ? "展开侧栏" : "收起侧栏";

  return (
    <Layout style={{ minHeight: "100vh" }}>
      {!isMobile && (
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
        <ConfigProvider theme={SIDER_MENU_THEME}>
          <Menu
            mode="inline"
            theme={mode}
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
          aria-label={mode === "dark" ? "切换浅色模式" : "切换深色模式"}
          title={mode === "dark" ? "切换浅色模式" : "切换深色模式"}
          onClick={toggleTheme}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") toggleTheme();
          }}
          style={{
            height: 44,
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
          {mode === "dark" ? (
            <MenuIcon>
              <circle cx="12" cy="12" r="4" />
              <path d="M12 2v2" />
              <path d="M12 20v2" />
              <path d="m4.93 4.93 1.41 1.41" />
              <path d="m17.66 17.66 1.41 1.41" />
              <path d="M2 12h2" />
              <path d="M20 12h2" />
              <path d="m6.34 17.66-1.41 1.41" />
              <path d="m19.07 4.93-1.41 1.41" />
            </MenuIcon>
          ) : (
            <MenuIcon>
              <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </MenuIcon>
          )}
          {!collapsed && <span>{mode === "dark" ? "浅色模式" : "深色模式"}</span>}
        </div>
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
      )}
      {isMobile && (
        <Drawer
          placement="left"
          open={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
          width={230}
          closable={false}
          styles={{ body: { padding: 0, display: "flex", flexDirection: "column", height: "100%", background: mode === "dark" ? "#141414" : "#ffffff" } }}
        >
          <div style={{ height: 56, display: "flex", alignItems: "center", gap: 10, padding: "0 16px", borderBottom: `1px solid ${borderColor}` }}>
            <span style={{ width: 28, height: 28, borderRadius: 8, background: token.colorPrimary, color: "#fff", display: "grid", placeItems: "center", flexShrink: 0 }}>
              <MenuIcon>
                <path d="M12 3l2.7 5.5 6 .9-4.3 4.2 1 6-5.4-2.8-5.4 2.8 1-6L3.3 9.4l6-.9z" />
              </MenuIcon>
            </span>
            <span style={{ fontSize: 16, fontWeight: 600, color: token.colorText }}>粉丝团任务助手</span>
          </div>
          <ConfigProvider theme={SIDER_MENU_THEME}>
            <Menu
              mode="inline"
              theme={mode}
              inlineIndent={16}
              items={MENU_ITEMS}
              selectedKeys={[current]}
              onClick={({ key }) => {
                setMobileMenuOpen(false);
                router.push(key);
              }}
              style={{ flex: 1, borderInlineEnd: "none", background: "transparent", paddingBlock: 8 }}
            />
          </ConfigProvider>
          <div
            role="button"
            tabIndex={0}
            onClick={toggleTheme}
            style={{
              height: 48,
              display: "flex",
              alignItems: "center",
              gap: 10,
              padding: "0 20px",
              borderTop: `1px solid ${borderColor}`,
              color: token.colorTextSecondary,
              cursor: "pointer",
            }}
          >
            {mode === "dark" ? (
              <MenuIcon>
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" /><path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" /><path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />
              </MenuIcon>
            ) : (
              <MenuIcon>
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
              </MenuIcon>
            )}
            <span>{mode === "dark" ? "浅色模式" : "深色模式"}</span>
          </div>
        </Drawer>
      )}
      <Layout style={{ minWidth: 0 }}>
        <Layout.Header
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: isMobile ? "0 12px" : "0 24px",
            height: isMobile ? 52 : 64,
            lineHeight: isMobile ? "52px" : "64px",
            borderBottom: `1px solid ${borderColor}`,
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 8, minWidth: 0 }}>
            {isMobile && (
              <Button
                type="text"
                icon={<MenuOutlined />}
                aria-label="打开导航菜单"
                onClick={() => setMobileMenuOpen(true)}
              />
            )}
            <span style={{ fontSize: 15, fontWeight: 600, whiteSpace: "nowrap" }}>{PAGE_TITLES[current] ?? "仪表盘"}</span>
          </span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: isMobile ? 6 : 12 }}>
            {!isMobile && connection.apiBase ? (
              <Typography.Text type="secondary" style={{ fontSize: 12 }} title={connection.apiBase}>
                {connection.apiBase}
              </Typography.Text>
            ) : null}
            <Tag color="success" style={{ marginInlineEnd: 0 }}>
              {isMobile ? "● 正常" : "● 服务正常"}
            </Tag>
            {!isMobile && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                自动刷新已开启
              </Typography.Text>
            )}
            <Button type="text" size="small" icon={<LogoutOutlined />} onClick={logout}>
              {isMobile ? "" : "断开"}
            </Button>
          </span>
        </Layout.Header>
        <Layout.Content style={{ padding: isMobile ? 12 : 24, minWidth: 0 }}>{children}</Layout.Content>
      </Layout>
    </Layout>
  );
}
