import "./globals.css";
import "./neon-theme.css";

export const metadata = {
  title: "Vibeport | AI Builder",
  description: "Your AI-native creation workspace"
};

export default function RootLayout({ children }) {
  return <html lang="zh-CN"><body>{children}</body></html>;
}
