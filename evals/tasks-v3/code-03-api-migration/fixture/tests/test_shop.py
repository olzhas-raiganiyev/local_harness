import unittest

import lib.http
import shop.catalog
import shop.cart
import shop.orders
import shop.payments
import shop.shipping
import shop.users
import shop.reviews
import shop.search
import shop.stock
import shop.coupons
import shop.notify
import shop.reports
import shop.wishlist
import shop.recommend
import shop.returns
import shop.analytics
class FakeTransport:
    def __init__(self):
        self.calls = []

    def __call__(self, method, url, *, body, timeout_s, retry, headers):
        self.calls.append((method, url, body, timeout_s, retry, headers))
        return {"status": 200}


class TestShopClients(unittest.TestCase):
    def setUp(self):
        self.t = FakeTransport()
        lib.http._transport = self.t

    def tearDown(self):
        lib.http._transport = None

    def check(self, fn, expected):
        self.assertEqual(fn("K"), {"status": 200})
        self.assertEqual(self.t.calls, [expected])

    def test_push_catalog_0(self):
        self.check(shop.catalog.push_catalog_0, ('GET', 'https://api.example.test/catalog/K', None, 10, 0, {}))

    def test_sync_catalog_1(self):
        self.check(shop.catalog.sync_catalog_1, ('GET', 'https://api.example.test/catalog?q=K', None, 3, 0, {}))

    def test_pull_catalog_2(self):
        self.check(shop.catalog.pull_catalog_2, ('POST', 'https://api.example.test/catalog', {'id': 'K'}, 10, 0, {}))

    def test_fetch_cart_0(self):
        self.check(shop.cart.fetch_cart_0, ('POST', 'https://api.example.test/cart/K', {'ok': True}, 10, 2, {}))

    def test_pull_cart_1(self):
        self.check(shop.cart.pull_cart_1, ('POST', 'https://api.example.test/cart/K/cancel', {'reason': 'user'}, 7, 1, {}))

    def test_send_cart_2(self):
        self.check(shop.cart.send_cart_2, ('GET', 'https://api.example.test/cart', None, 10, 0, {'X-Key': 'K'}))

    def test_push_orders_0(self):
        self.check(shop.orders.push_orders_0, ('GET', 'https://api.example.test/orders/K/history', None, 5, 0, {'Accept': 'json'}))

    def test_load_orders_1(self):
        self.check(shop.orders.load_orders_1, ('POST', 'https://api.example.test/orders/bulk', ['K'], 4, 3, {}))

    def test_pull_orders_2(self):
        self.check(shop.orders.pull_orders_2, ('GET', 'https://api.example.test/orders/K', None, 10, 0, {}))

    def test_load_payments_0(self):
        self.check(shop.payments.load_payments_0, ('GET', 'https://api.example.test/payments?q=K', None, 3, 0, {}))

    def test_send_payments_1(self):
        self.check(shop.payments.send_payments_1, ('POST', 'https://api.example.test/payments', {'id': 'K'}, 10, 0, {}))

    def test_send_payments_2(self):
        self.check(shop.payments.send_payments_2, ('POST', 'https://api.example.test/payments/K', {'ok': True}, 10, 2, {}))

    def test_load_shipping_0(self):
        self.check(shop.shipping.load_shipping_0, ('POST', 'https://api.example.test/shipping/K/cancel', {'reason': 'user'}, 7, 1, {}))

    def test_load_shipping_1(self):
        self.check(shop.shipping.load_shipping_1, ('GET', 'https://api.example.test/shipping', None, 10, 0, {'X-Key': 'K'}))

    def test_fetch_shipping_2(self):
        self.check(shop.shipping.fetch_shipping_2, ('GET', 'https://api.example.test/shipping/K/history', None, 5, 0, {'Accept': 'json'}))

    def test_pull_users_0(self):
        self.check(shop.users.pull_users_0, ('POST', 'https://api.example.test/users/bulk', ['K'], 4, 3, {}))

    def test_push_users_1(self):
        self.check(shop.users.push_users_1, ('GET', 'https://api.example.test/users/K', None, 10, 0, {}))

    def test_fetch_users_2(self):
        self.check(shop.users.fetch_users_2, ('GET', 'https://api.example.test/users?q=K', None, 3, 0, {}))

    def test_load_reviews_0(self):
        self.check(shop.reviews.load_reviews_0, ('POST', 'https://api.example.test/reviews', {'id': 'K'}, 10, 0, {}))

    def test_load_reviews_1(self):
        self.check(shop.reviews.load_reviews_1, ('POST', 'https://api.example.test/reviews/K', {'ok': True}, 10, 2, {}))

    def test_pull_reviews_2(self):
        self.check(shop.reviews.pull_reviews_2, ('POST', 'https://api.example.test/reviews/K/cancel', {'reason': 'user'}, 7, 1, {}))

    def test_fetch_search_0(self):
        self.check(shop.search.fetch_search_0, ('GET', 'https://api.example.test/search', None, 10, 0, {'X-Key': 'K'}))

    def test_load_search_1(self):
        self.check(shop.search.load_search_1, ('GET', 'https://api.example.test/search/K/history', None, 5, 0, {'Accept': 'json'}))

    def test_load_search_2(self):
        self.check(shop.search.load_search_2, ('POST', 'https://api.example.test/search/bulk', ['K'], 4, 3, {}))

    def test_load_stock_0(self):
        self.check(shop.stock.load_stock_0, ('GET', 'https://api.example.test/stock/K', None, 10, 0, {}))

    def test_send_stock_1(self):
        self.check(shop.stock.send_stock_1, ('GET', 'https://api.example.test/stock?q=K', None, 3, 0, {}))

    def test_pull_stock_2(self):
        self.check(shop.stock.pull_stock_2, ('POST', 'https://api.example.test/stock', {'id': 'K'}, 10, 0, {}))

    def test_sync_coupons_0(self):
        self.check(shop.coupons.sync_coupons_0, ('POST', 'https://api.example.test/coupons/K', {'ok': True}, 10, 2, {}))

    def test_push_coupons_1(self):
        self.check(shop.coupons.push_coupons_1, ('POST', 'https://api.example.test/coupons/K/cancel', {'reason': 'user'}, 7, 1, {}))

    def test_push_coupons_2(self):
        self.check(shop.coupons.push_coupons_2, ('GET', 'https://api.example.test/coupons', None, 10, 0, {'X-Key': 'K'}))

    def test_load_notify_0(self):
        self.check(shop.notify.load_notify_0, ('GET', 'https://api.example.test/notify/K/history', None, 5, 0, {'Accept': 'json'}))

    def test_pull_notify_1(self):
        self.check(shop.notify.pull_notify_1, ('POST', 'https://api.example.test/notify/bulk', ['K'], 4, 3, {}))

    def test_sync_notify_2(self):
        self.check(shop.notify.sync_notify_2, ('GET', 'https://api.example.test/notify/K', None, 10, 0, {}))

    def test_pull_reports_0(self):
        self.check(shop.reports.pull_reports_0, ('GET', 'https://api.example.test/reports?q=K', None, 3, 0, {}))

    def test_load_reports_1(self):
        self.check(shop.reports.load_reports_1, ('POST', 'https://api.example.test/reports', {'id': 'K'}, 10, 0, {}))

    def test_load_reports_2(self):
        self.check(shop.reports.load_reports_2, ('POST', 'https://api.example.test/reports/K', {'ok': True}, 10, 2, {}))

    def test_fetch_wishlist_0(self):
        self.check(shop.wishlist.fetch_wishlist_0, ('POST', 'https://api.example.test/wishlist/K/cancel', {'reason': 'user'}, 7, 1, {}))

    def test_sync_wishlist_1(self):
        self.check(shop.wishlist.sync_wishlist_1, ('GET', 'https://api.example.test/wishlist', None, 10, 0, {'X-Key': 'K'}))

    def test_push_wishlist_2(self):
        self.check(shop.wishlist.push_wishlist_2, ('GET', 'https://api.example.test/wishlist/K/history', None, 5, 0, {'Accept': 'json'}))

    def test_push_recommend_0(self):
        self.check(shop.recommend.push_recommend_0, ('POST', 'https://api.example.test/recommend/bulk', ['K'], 4, 3, {}))

    def test_pull_recommend_1(self):
        self.check(shop.recommend.pull_recommend_1, ('GET', 'https://api.example.test/recommend/K', None, 10, 0, {}))

    def test_send_recommend_2(self):
        self.check(shop.recommend.send_recommend_2, ('GET', 'https://api.example.test/recommend?q=K', None, 3, 0, {}))

    def test_fetch_returns_0(self):
        self.check(shop.returns.fetch_returns_0, ('POST', 'https://api.example.test/returns', {'id': 'K'}, 10, 0, {}))

    def test_fetch_returns_1(self):
        self.check(shop.returns.fetch_returns_1, ('POST', 'https://api.example.test/returns/K', {'ok': True}, 10, 2, {}))

    def test_fetch_returns_2(self):
        self.check(shop.returns.fetch_returns_2, ('POST', 'https://api.example.test/returns/K/cancel', {'reason': 'user'}, 7, 1, {}))

    def test_sync_analytics_0(self):
        self.check(shop.analytics.sync_analytics_0, ('GET', 'https://api.example.test/analytics', None, 10, 0, {'X-Key': 'K'}))

    def test_push_analytics_1(self):
        self.check(shop.analytics.push_analytics_1, ('GET', 'https://api.example.test/analytics/K/history', None, 5, 0, {'Accept': 'json'}))

    def test_fetch_analytics_2(self):
        self.check(shop.analytics.fetch_analytics_2, ('POST', 'https://api.example.test/analytics/bulk', ['K'], 4, 3, {}))
