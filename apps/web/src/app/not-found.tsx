import Link from "next/link";

export default function NotFound() {
  return (
    <div className="shell">
      <h1>Not found</h1>
      <p className="lede">That page or repository is not listed.</p>
      <p>
        <Link href="/repos">Browse repositories</Link> · <Link href="/">Go home</Link>
      </p>
    </div>
  );
}
