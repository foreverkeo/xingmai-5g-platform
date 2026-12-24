import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "星脉 5G 消息融合云通信平台 — 平安时报政务融媒",
  description: "2027 年浙江省公安厅新闻中心《平安时报》5G 消息融合云通信平台",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body className="min-h-screen bg-background font-sans text-foreground">
        {children}
      </body>
    </html>
  );
}
