import type { Metadata } from "next"

export const metadata: Metadata = {
  title: "Entries · Fuelmeter",
}

export default function Layout({ children }: { children: React.ReactNode }) {
  return children
}
