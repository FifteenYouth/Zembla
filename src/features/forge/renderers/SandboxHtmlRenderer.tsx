import { useEffect, useMemo, useRef, useState } from "react";
import {
  buildSandboxHtmlDocument,
  forgeBridgeMessageSchema,
  readDocumentForgeThemeVars,
} from "../protocol";
import type { ForgeRendererProps } from "./registry";

function makeBridgeToken(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `forge-${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

function SandboxHtmlFrame({
  title,
  description,
  dataHash,
  parsedData,
  htmlDoc,
  bridgeToken,
  onNavigate,
  onProposeDataUpdate,
  onAskAtlas,
}: {
  title: string;
  description: string;
  dataHash: string;
  parsedData: unknown;
  htmlDoc: string;
  bridgeToken: string;
  onNavigate: (path: string, line?: number) => void;
  onProposeDataUpdate: (nextDataJson: string) => void;
  onAskAtlas: (prompt: string) => void;
}) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [iframeReady, setIframeReady] = useState(false);

  const supportsBlobUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function";

  const blobUrl = useMemo(() => {
    if (!supportsBlobUrl) return null;
    const blob = new Blob([htmlDoc], { type: "text/html;charset=utf-8" });
    return URL.createObjectURL(blob);
  }, [htmlDoc, supportsBlobUrl]);

  useEffect(() => {
    if (!blobUrl || typeof URL.revokeObjectURL !== "function") return;
    return () => {
      URL.revokeObjectURL(blobUrl);
    };
  }, [blobUrl]);

  const payloadRef = useRef({
    title,
    description,
    data: parsedData,
  });
  useEffect(() => {
    payloadRef.current = {
      title,
      description,
      data: parsedData,
    };
  }, [title, description, parsedData]);

  const callbacksRef = useRef({
    onNavigate,
    onProposeDataUpdate,
    onAskAtlas,
  });
  useEffect(() => {
    callbacksRef.current = {
      onNavigate,
      onProposeDataUpdate,
      onAskAtlas,
    };
  }, [onNavigate, onProposeDataUpdate, onAskAtlas]);

  useEffect(() => {
    if (!iframeReady) return;
    const targetWindow = iframeRef.current?.contentWindow;
    if (!targetWindow) return;
    targetWindow.postMessage(
      {
        source: "zembla-host",
        token: bridgeToken,
        type: "data",
        payload: {
          title,
          description,
          data: parsedData,
          theme: readDocumentForgeThemeVars(),
        },
      },
      "*",
    );
  }, [bridgeToken, dataHash, description, title, parsedData, iframeReady]);

  useEffect(() => {
    function handleMessage(event: MessageEvent) {
      const targetWindow = iframeRef.current?.contentWindow;
      if (!targetWindow || event.source !== targetWindow) return;
      if (event.origin !== "null" && event.origin !== "") return;

      const parsed = forgeBridgeMessageSchema.safeParse(event.data);
      if (!parsed.success || parsed.data.token !== bridgeToken) return;

      switch (parsed.data.type) {
        case "ready": {
          setIframeReady(true);
          targetWindow.postMessage(
            {
              source: "zembla-host",
              token: bridgeToken,
              type: "init",
              payload: {
                ...payloadRef.current,
                theme: readDocumentForgeThemeVars(),
              },
            },
            "*",
          );
          break;
        }
        case "navigate": {
          callbacksRef.current.onNavigate(parsed.data.path, parsed.data.line ?? undefined);
          break;
        }
        case "propose_data_update": {
          callbacksRef.current.onProposeDataUpdate(
            JSON.stringify(parsed.data.data ?? {}, null, 2),
          );
          break;
        }
        case "ask_atlas": {
          callbacksRef.current.onAskAtlas(parsed.data.prompt);
          break;
        }
      }
    }

    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [bridgeToken]);

  return (
    <div className="relative flex min-h-[420px] flex-1 flex-col overflow-hidden rounded-md border border-line bg-bg">
      <iframe
        ref={iframeRef}
        title={title}
        sandbox="allow-scripts"
        src={supportsBlobUrl ? (blobUrl ?? undefined) : undefined}
        srcDoc={supportsBlobUrl ? undefined : htmlDoc}
        className="h-full min-h-[420px] w-full flex-1 border-0 bg-bg"
      />
    </div>
  );
}

export function SandboxHtmlRenderer({
  detail,
  parsedData,
  onNavigate,
  onProposeDataUpdate,
  onAskAtlas,
}: ForgeRendererProps) {
  const [bridgeToken] = useState(() => makeBridgeToken());
  const htmlDoc = useMemo(() => {
    const themeVars = readDocumentForgeThemeVars();
    return buildSandboxHtmlDocument(detail.html_raw ?? "", bridgeToken, themeVars);
  }, [detail.html_raw, bridgeToken]);

  return (
    <SandboxHtmlFrame
      key={htmlDoc}
      title={detail.summary.title}
      description={detail.summary.description}
      dataHash={detail.data_hash}
      parsedData={parsedData}
      htmlDoc={htmlDoc}
      bridgeToken={bridgeToken}
      onNavigate={onNavigate}
      onProposeDataUpdate={onProposeDataUpdate}
      onAskAtlas={onAskAtlas}
    />
  );
}
