'use strict';
let stripeClient=null;function stripe(){if(!process.env.STRIPE_SECRET_KEY)throw new Error('Stripe is not configured');if(!stripeClient)stripeClient=require('stripe')(process.env.STRIPE_SECRET_KEY);return stripeClient;}
async function createCustomer(email,userId){return stripe().customers.create({email,metadata:{user_id:userId}});}
async function createCheckout({customerId,priceId,userId,planId,interval,billingCountry,successUrl,cancelUrl}){const tax=process.env.STRIPE_TAX_ENABLED==='true';return stripe().checkout.sessions.create({mode:'subscription',customer:customerId,line_items:[{price:priceId,quantity:1}],billing_address_collection:'required',customer_update:{address:'auto'},tax_id_collection:{enabled:true},...(tax?{automatic_tax:{enabled:true}}:{}),subscription_data:{metadata:{user_id:userId,plan_id:planId,interval,billing_country:billingCountry}},success_url:successUrl,cancel_url:cancelUrl,metadata:{user_id:userId,plan_id:planId,interval,billing_country:billingCountry}});}
async function createPortalSession(customerId,returnUrl){return stripe().billingPortal.sessions.create({customer:customerId,return_url:returnUrl});}
async function manageSubscription(id,priceId){return stripe().subscriptions.update(id,{items:[{id:(await stripe().subscriptions.retrieve(id)).items.data[0].id,price:priceId}],proration_behavior:'create_prorations'});}
function handleWebhook(raw,signature,secret){return stripe().webhooks.constructEvent(raw,signature,secret);}
async function cancel(id,atPeriodEnd=true){return stripe().subscriptions.update(id,{cancel_at_period_end:atPeriodEnd});}
async function refund(paymentIntentId,amount){return stripe().refunds.create({payment_intent:paymentIntentId,...(amount?{amount}:{})});}
async function getStatus(id){return stripe().subscriptions.retrieve(id);}
module.exports={createCustomer,createCheckout,createPortalSession,manageSubscription,handleWebhook,cancel,refund,getStatus};
