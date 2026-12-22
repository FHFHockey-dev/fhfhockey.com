import React from "react";
import { createRoot } from "react-dom/client";
import "styles/globals.css"; // served without its external font imports
import RankingsPage from "../../../pages/rankings";

createRoot(document.getElementById("root")!).render(<RankingsPage />);
