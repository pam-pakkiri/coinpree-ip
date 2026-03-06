import ICTTerminal from "@/components/ICTTerminal";
import { getICTSignalsAction } from "@/app/actions";

export default async function ICTPage() {
  // Server-side prefetch for first paint
  const initialData = await getICTSignalsAction();

  return (
    <div className="p-4 md:p-6 lg:p-8">
      <ICTTerminal
        initialData={initialData}
        fetchAction={getICTSignalsAction}
      />
    </div>
  );
}
