"use client";

import { api } from "@/lib/api";
import { ReloadOutlined } from "@ant-design/icons";
import { App, Button, Flex, Modal, Spin, Tag, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";

type QrStartResp = {
  auth_code: string;
  url: string;
  qr_data_url: string;
};

type QrPollResp = {
  status: "waiting" | "scanned" | "expired" | "ok" | "error";
  message?: string;
  updated?: boolean;
};

export function QrLoginModal({
  open,
  onCancel,
  onSuccess,
}: {
  open: boolean;
  onCancel: () => void;
  onSuccess: () => void;
}) {
  const { message } = App.useApp();
  const [loading, setLoading] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [authCode, setAuthCode] = useState("");
  const [status, setStatus] = useState<QrPollResp["status"]>("waiting");
  const [statusText, setStatusText] = useState("正在生成二维码...");
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const loadQr = useCallback(async () => {
    stopPolling();
    setLoading(true);
    setQrDataUrl("");
    setAuthCode("");
    setStatus("waiting");
    setStatusText("正在生成二维码...");
    try {
      const data = await api<QrStartResp>("/api/accounts/qr/start", { method: "POST" });
      setQrDataUrl(data.qr_data_url);
      setAuthCode(data.auth_code);
      setStatus("waiting");
      setStatusText("请使用手机 B 站 App 扫码登录");
    } catch (e) {
      setStatus("error");
      setStatusText(`获取二维码失败：${e}`);
    } finally {
      setLoading(false);
    }
  }, [stopPolling]);

  useEffect(() => {
    if (open) {
      loadQr();
    } else {
      stopPolling();
    }
    return stopPolling;
  }, [open, loadQr, stopPolling]);

  useEffect(() => {
    if (!open || !authCode || status === "expired" || status === "ok" || status === "error") {
      return;
    }
    timerRef.current = setInterval(async () => {
      try {
        const res = await api<QrPollResp>("/api/accounts/qr/poll", {
          method: "POST",
          body: JSON.stringify({ auth_code: authCode }),
        });
        setStatus(res.status);
        if (res.message) setStatusText(res.message);
        if (res.status === "ok") {
          stopPolling();
          message.success(res.message || "扫码登录成功");
          onSuccess();
          onCancel();
        } else if (res.status === "expired" || res.status === "error") {
          stopPolling();
        }
      } catch {
        // 网络瞬时抖动忽略，下个周期继续轮询
      }
    }, 2000);
    return stopPolling;
  }, [open, authCode, status, stopPolling, message, onSuccess, onCancel]);

  const tagColor =
    status === "scanned"
      ? "processing"
      : status === "ok"
      ? "success"
      : status === "expired" || status === "error"
      ? "error"
      : "default";

  return (
    <Modal
      title="扫码添加 / 续期 B 站账号"
      open={open}
      onCancel={onCancel}
      footer={
        <Flex justify="space-between" align="center">
          <Button icon={<ReloadOutlined />} onClick={loadQr} loading={loading}>
            刷新二维码
          </Button>
          <Button onClick={onCancel}>关闭</Button>
        </Flex>
      }
      width={380}
      destroyOnHidden
    >
      <Flex vertical align="center" gap={14} style={{ padding: "12px 0" }}>
        <div
          style={{
            width: 220,
            height: 220,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            border: "1px solid var(--ant-color-border)",
            borderRadius: 8,
            background: "#fff",
            overflow: "hidden",
          }}
        >
          {loading ? (
            <Spin />
          ) : qrDataUrl ? (
            <img src={qrDataUrl} alt="B站登录二维码" style={{ width: 210, height: 210 }} />
          ) : (
            <Typography.Text type="secondary">二维码不可用</Typography.Text>
          )}
        </div>
        <Tag color={tagColor}>{statusText}</Tag>
        <Typography.Text type="secondary" style={{ fontSize: 12, textAlign: "center" }}>
          使用官方 TV 端扫码接口直连 B 站，获取 access_key 后自动保存；若该 UID 已存在，则自动更新其凭证。
        </Typography.Text>
      </Flex>
    </Modal>
  );
}
