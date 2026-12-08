import { boot, toast, setButtonLoading } from "./page-utils.js";
import { validateAbuseReport, validateContactMessage } from "./validation.js";
import { alertBox, showErrors } from "./layout.js";

const { services } = await boot({ active: "contact.html" });

function handle(form, alertRegion, submit, validator, action, successMessage) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    alertRegion.hidden = true;
    const data = Object.fromEntries(new FormData(form).entries());
    const validation = validator(data);
    if (!validation.ok) {
      showErrors(validation.errors, form);
      return;
    }
    setButtonLoading(submit, true, "Sending…");
    try {
      const result = await action(validation.value);
      if (!result.ok) {
        alertRegion.hidden = false;
        alertRegion.replaceChildren(alertBox({
          variant: "danger",
          title: "Message not sent",
          message: result.errors?.map((error) => error.message).join(" ") || result.message || "Please try again.",
        }));
        return;
      }
      form.reset();
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({ variant: "success", title: "Message sent", message: successMessage }));
      toast(successMessage);
    } catch (error) {
      console.error(error);
      alertRegion.hidden = false;
      alertRegion.replaceChildren(alertBox({
        variant: "danger",
        title: "Message not sent",
        message: error?.code === "AUTH_REQUIRED"
          ? "Sign in to submit an abuse report. You can use the demo buyer account to explore the flow."
          : "The message could not be sent. Please try again later.",
      }));
    } finally {
      setButtonLoading(submit, false);
    }
  });
}

handle(
  document.getElementById("contact-form"),
  document.getElementById("contact-alert"),
  document.getElementById("contact-submit"),
  validateContactMessage,
  (value) => services.store.createContactMessage(value),
  "Your message was recorded. This pilot does not guarantee an email reply; a monitored inbox must be configured before launch.",
);

handle(
  document.getElementById("abuse-form"),
  document.getElementById("abuse-alert"),
  document.getElementById("abuse-submit"),
  validateAbuseReport,
  (value) => services.store.createAbuseReport(value),
  "Your report was recorded for human review. Do not send additional sensitive data.",
);
