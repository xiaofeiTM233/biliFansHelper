// panel/app/logs/page.tsx
"use client";

import { api } from "@/lib/api";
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

export default function LogsPage() {
  const { token } = theme.useToken();
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [keyword, setKeyword] = useState("");
  const [level, setLevel] = useState("all");
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await api<LogItem[]>("/api/logs?n=500");
      setLogs(data.slice().reverse());
    } catch {
      // 后端未就绪时保持当前内容，下轮重试
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 3000);
    return () => clearInterval(timer);
  }, [refresh]);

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
            style={{ width: 150, maxWidth: "100%" }}
          />
          <Select
            size="small"
            value={level}
            onChange={setLevel}
            style={{ width: 105 }}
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
