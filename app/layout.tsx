import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "暂存",
  description: "一个只把内容保存在当前浏览器中的简洁多标签文本工具。",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
