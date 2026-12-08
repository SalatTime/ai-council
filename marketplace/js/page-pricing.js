import { boot, toast } from "./page-utils.js";
import { openModal } from "./layout.js";

const { services } = await boot({ active: "pricing.html" });

document.querySelectorAll("[data-plan]").forEach((button) => {
  button.addEventListener("click", async () => {
    const planId = button.dataset.plan;
    if (planId === "free") {
      toast("The free tier is the current pilot default. No payment is needed.");
      return;
    }
    const result = await services.payments.requestUpgrade(planId);
    openModal({
      title: result.ok ? "Request received" : "Billing is disabled",
      description: result.message,
      actions: [{ label: "Close", className: "btn btn-primary" }],
    });
  });
});
