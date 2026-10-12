
import Razorpay from "razorpay";
import env from "./env.js";

const razorpay = new Razorpay({
  key_id: env.RZ_PAY.KEY_ID,
  key_secret: env.RZ_PAY.KEY_SECRET,
});

export default razorpay;