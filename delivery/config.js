/* HIPCO Delivery connection settings. Same Supabase project as HIPCO Deals (../config.js).
   The publishable key is safe to publish: the database only answers people who are signed in and on
   the delivery team list (row-level security). Never put the service_role / secret key here. */
window.HIPCO_DLV = {
  supabaseUrl: "https://lkgvghqvtkbqrovfohqe.supabase.co",
  supabaseKey: "sb_publishable_8SdHt5bwnaqy-AUJont3wA_JxEEXm2O",
  bucket: "dlv-files",
  readFn: "dlv-read"      // Edge Function that reads a delivery-order photo (optional)
};
