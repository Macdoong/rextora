import Link from "next/link";

export default function NotFound() {
  return (
    <main
      className="flex min-h-[70vh] flex-col items-center justify-center px-6 py-16 text-center"
      data-testid="localized-not-found"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0f1621] p-8 shadow-xl">
        <p className="text-xs font-semibold tracking-widest text-emerald-300 uppercase">
          404 · 페이지를 찾을 수 없음
        </p>
        <h1 className="mt-3 text-2xl font-semibold text-slate-100">
          요청한 페이지를 찾을 수 없습니다
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-400">
          주소가 변경되었거나 존재하지 않는 화면입니다. 아래 버튼으로 워크스페이스나 AI Desk로 안전하게 돌아가세요.
        </p>
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <Link
            href="/dashboard"
            className="inline-flex min-h-10 items-center justify-center rounded-lg bg-emerald-400 px-5 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300"
            data-testid="not-found-home"
          >
            워크스페이스로 이동
          </Link>
          <Link
            href="/ai-desk"
            className="inline-flex min-h-10 items-center justify-center rounded-lg border border-slate-700 bg-slate-900/60 px-5 text-sm font-medium text-slate-200 transition hover:border-slate-500 hover:text-white"
            data-testid="not-found-ai-desk"
          >
            AI Desk 열기
          </Link>
        </div>
      </div>
    </main>
  );
}
