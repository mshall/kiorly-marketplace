import { useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { LoadingState } from "@/components/states";
import { keepTicket } from "./ticket";

/** `/h/:ref`: keep the ticket, take it out of the address bar at once, continue on the signed-in page. */
export default function SiteHandoffPage() {
  const { ref = "" } = useParams(); const nav = useNavigate();
  useEffect(() => { keepTicket(ref); nav("/my-site-requests", { replace: true }); }, [ref, nav]);
  return <LoadingState />;
}
