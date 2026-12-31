// panel/app/logs/page.tsx
"use client";

import { api } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import { LogItem } from "@/lib/types";
import { Button, Card, Empty, Flex, Input, Select, Tag, theme } from "antd";
import { FileTextOutlined } from "@ant-design/icons";
import { CARD_STYLES, CardTitle } from "../card";
import { useCallback, useEffect, useMemo, useState } from "react";

const LEVEL_COLOR: Record<string, string> = {
  INFO: "processing",
  WARNING: "warning",
  ERROR: "error",
};

// 与服务端环形缓冲大小一致，实时追加时据此裁掉最旧的条目
const LOG_LIMIT = 500;

export default function LogsPage() {
  const { token } = theme.useToken();
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [keyword, setKeyword] = useState("");
  const [level, setLevel] = useState("all");
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await api<LogItem[]>(`/api/logs?n=${LOG_LIMIT}`);
      setLogs(data.slice().reverse());
    } catch {
      // 后端未就绪时保持当前内容，下轮重试
    } finally {
      setLoaded(true);
    }
  }, []);

  // 实时通道可用时新日志逐条推送到页首，不再定时拉取；重连后的 snapshot 全量拉一次补齐断线期间的缺口
  const realtime = useRealtime((event) => {
    if (event.type === "log") {
      const { time, level: itemLevel, message } = event;
      setLogs((prev) => [{ time, level: itemLevel, message }, ...prev].slice(0, LOG_LIMIT));
    } else if (event.type === "snapshot") {
      void refresh();
    }
  });

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 实时通道断开或不可用期间退回定时轮询
  useEffect(() => {
    if (realtime) return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [realtime, refresh]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return logs.filter((log) => {
      if (level !== "all" && log.level !== level) return false;
      if (kw && !log.message.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [logs, level, keyword]);

  return (
    <Card
      title={<CardTitle icon={<FileTextOutlined />}>运行日志</CardTitle>}
      extra={
        <Flex gap={8} align="center" wrap="wrap">
          <Input
            allowClear
            size="small"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索日志…"
            style={{ width: 180 }}
          />
          <Select
            size="small"
            value={level}
            onChange={setLevel}
            style={{ width: 120 }}
            options={[
              { value: "all", label: "全部级别" },
              { value: "INFO", label: "INFO" },
              { value: "WARNING", label: "WARNING" },
              { value: "ERROR", label: "ERROR" },
            ]}
          />
          <Button size="small" onClick={refresh}>
            刷新
          </Button>
        </Flex>
      }
      styles={{ header: CARD_STYLES.header, body: { padding: "8px 20px 12px" } }}
    >
      {filtered.length === 0 ? (
        <Empty description={loaded ? "暂无日志" : "加载中"} />
      ) : (
        <div>
          {filtered.map((log, index) => (
            <Flex
              key={`${log.time}-${index}`}
              align="baseline"
              gap={10}
              style={{
                padding: "6px 0",
                borderBottom:
                  index === filtered.length - 1 ? "none" : `1px solid ${token.colorBorderSecondary}`,
                fontSize: 13,
              }}
            >
              <span
                className="mono"
                title={log.time}
                style={{
                  flexShrink: 0,
                  width: 64,
                  fontSize: 12,
                  color: token.colorTextTertiary,
                }}
              >
                {log.time.length > 11 ? log.time.slice(11) : log.time}
              </span>
              <Tag
                color={LEVEL_COLOR[log.level] ?? "default"}
                style={{ flexShrink: 0, minWidth: 66, textAlign: "center", marginInlineEnd: 0 }}
              >
                {log.level}
              </Tag>
              <span style={{ wordBreak: "break-word", flex: 1 }}>{log.message}</span>
            </Flex>
          ))}
        </div>
      )}
    </Card>
  );
}
