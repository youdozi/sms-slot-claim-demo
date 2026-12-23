import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Cancelled slot, first tap wins | SMS waitlist demo",
  description:
    "Demo with synthetic data and simulated SMS: a cancelled dental slot is offered to waiting patients and exactly one can claim it.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
